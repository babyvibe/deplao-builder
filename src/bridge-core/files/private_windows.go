//go:build windows

package files

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"unsafe"
)

// Ported from src/bridge-e2ee/bridge/private_file_windows.go without
// golang.org/x/sys: Windows ignores Unix mode bits, so the temp file is
// created with a protected DACL granting full control to the current user
// and LocalSystem only. The descriptor is applied by CREATE_NEW itself, so
// no other account can open the file before it is restricted. A rename on
// the same volume keeps the descriptor.

var (
	modAdvapi32                           = syscall.NewLazyDLL("advapi32.dll")
	procConvertStringSDToSD               = modAdvapi32.NewProc("ConvertStringSecurityDescriptorToSecurityDescriptorW")
	modKernel32                           = syscall.NewLazyDLL("kernel32.dll")
	procLocalFree                         = modKernel32.NewProc("LocalFree")
	errFileExists           syscall.Errno = 80  // ERROR_FILE_EXISTS
	errAlreadyExists        syscall.Errno = 183 // ERROR_ALREADY_EXISTS
)

const (
	sddlRevision1 = 1
	localSystem   = "S-1-5-18"
)

func currentUserSID() (string, error) {
	token, err := syscall.OpenCurrentProcessToken()
	if err != nil {
		return "", fmt.Errorf("open process token: %w", err)
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil {
		return "", fmt.Errorf("read process user: %w", err)
	}
	if user == nil || user.User.Sid == nil {
		return "", errors.New("read process user: user SID is missing")
	}
	return user.User.Sid.String()
}

func createPrivateTemp(dir, prefix string) (*os.File, error) {
	sid, err := currentUserSID()
	if err != nil {
		return nil, err
	}
	sddl := "O:" + sid + "D:P(A;;FA;;;" + sid + ")"
	if sid != localSystem {
		sddl += "(A;;FA;;;SY)"
	}
	sddlPtr, err := syscall.UTF16PtrFromString(sddl)
	if err != nil {
		return nil, fmt.Errorf("encode security descriptor: %w", err)
	}
	var descriptor uintptr
	ok, _, callErr := procConvertStringSDToSD.Call(
		uintptr(unsafe.Pointer(sddlPtr)),
		sddlRevision1,
		uintptr(unsafe.Pointer(&descriptor)),
		0,
	)
	if ok == 0 {
		return nil, fmt.Errorf("build private security descriptor: %w", callErr)
	}
	defer procLocalFree.Call(descriptor)

	attributes := syscall.SecurityAttributes{
		Length:             uint32(unsafe.Sizeof(syscall.SecurityAttributes{})),
		SecurityDescriptor: descriptor,
	}
	for attempt := 0; attempt < 100; attempt++ {
		suffix := make([]byte, 16)
		if _, err := rand.Read(suffix); err != nil {
			return nil, fmt.Errorf("generate temporary file name: %w", err)
		}
		path := filepath.Join(dir, prefix+hex.EncodeToString(suffix))
		pathPtr, err := syscall.UTF16PtrFromString(path)
		if err != nil {
			return nil, fmt.Errorf("encode temporary file path: %w", err)
		}
		handle, err := syscall.CreateFile(
			pathPtr,
			syscall.GENERIC_READ|syscall.GENERIC_WRITE,
			0,
			&attributes,
			syscall.CREATE_NEW,
			syscall.FILE_ATTRIBUTE_NORMAL,
			0,
		)
		if errors.Is(err, errFileExists) || errors.Is(err, errAlreadyExists) {
			continue
		}
		if err != nil {
			return nil, err
		}
		file := os.NewFile(uintptr(handle), path)
		if file == nil {
			_ = syscall.CloseHandle(handle)
			_ = os.Remove(path)
			return nil, errors.New("wrap temporary file handle")
		}
		return file, nil
	}
	return nil, errors.New("create unique temporary file after 100 attempts")
}
