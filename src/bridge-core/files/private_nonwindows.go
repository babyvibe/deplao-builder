//go:build !windows

package files

import "os"

// createPrivateTemp creates an owner-only (0600) temp file in dir.
func createPrivateTemp(dir, prefix string) (*os.File, error) {
	file, err := os.CreateTemp(dir, prefix+"*")
	if err != nil {
		return nil, err
	}
	if err := file.Chmod(0o600); err != nil {
		_ = file.Close()
		_ = os.Remove(file.Name())
		return nil, err
	}
	return file, nil
}
