// Package redact removes secrets and personal data from text before it is
// logged or returned to Node. It masks cookies, Authorization headers and
// bearer tokens, URL query strings, long base64 blobs, UUIDs, XML payloads,
// and digit runs (user ids, phone numbers: only the last 3 digits stay).
package redact

import (
	"bytes"
	"encoding/json"
	"regexp"
	"strings"
)

// Redacted replaces a value that is hidden completely.
const Redacted = "[redacted]"

var (
	cookiePattern = regexp.MustCompile(`(?i)\b(c_user|xs|fr|datr|sb|presence|access_token|sessionid|ds_user_id|csrftoken|rur|mid|shbid|shbts|ig_did|urlgen|wd|dpr)=("[^"]*"|[^;\s&"',]+)`)
	authPattern   = regexp.MustCompile(`(?i)\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|bot|token|igt:\d+:)\s*)?[^\s"',;]+`)
	bearerPattern = regexp.MustCompile(`(?i)\bbearer\s+[A-Za-z0-9._~+/=-]+`)
	urlQuery      = regexp.MustCompile(`(https?://[^\s?"']+)\?[^\s"']+`)
	base64Blob    = regexp.MustCompile(`[A-Za-z0-9+/_-]{65,}={0,2}`)
	uuidPattern   = regexp.MustCompile(`(?i)\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b`)
	xmlTagPattern = regexp.MustCompile(`(?i)</?[a-z][^>]*>`)
	// International phone numbers with separators: +84 912 345 678.
	intlPhone = regexp.MustCompile(`\+\d[\d \-.()]{6,}\d`)
	// Local phone numbers with separators: 0912 345 678, 0912-345-678.
	localPhone = regexp.MustCompile(`\b0\d{2,3}[ .-]\d{3}[ .-]\d{3,4}\b`)
	// Plain digit runs of 7 or more: user ids, thread ids, phone numbers.
	digitRun   = regexp.MustCompile(`\d{7,}`)
	keyCleaner = strings.NewReplacer("_", "", "-", "", ".", "")
)

// MaskDigits keeps only the last 3 digits of value: "+84 912 345 678" -> "***678".
func MaskDigits(value string) string {
	digits := make([]byte, 0, len(value))
	for i := 0; i < len(value); i++ {
		if value[i] >= '0' && value[i] <= '9' {
			digits = append(digits, value[i])
		}
	}
	if len(digits) <= 3 {
		return "***"
	}
	return "***" + string(digits[len(digits)-3:])
}

// String redacts free text. Text that looks like XML (protocol nodes,
// message stanzas) is hidden entirely.
func String(value string) string {
	if value == "" {
		return value
	}
	if xmlTagPattern.MatchString(value) {
		return Redacted
	}
	value = cookiePattern.ReplaceAllString(value, `$1=`+Redacted)
	value = authPattern.ReplaceAllString(value, `${1}`+Redacted)
	value = bearerPattern.ReplaceAllString(value, "Bearer "+Redacted)
	value = urlQuery.ReplaceAllString(value, `$1?`+Redacted)
	value = uuidPattern.ReplaceAllString(value, Redacted)
	value = base64Blob.ReplaceAllStringFunc(value, func(match string) string {
		// A long run of digits only is an id, not a blob: mask it the same way.
		if strings.Trim(match, "0123456789") == "" {
			return MaskDigits(match)
		}
		return Redacted
	})
	value = intlPhone.ReplaceAllStringFunc(value, MaskDigits)
	value = localPhone.ReplaceAllStringFunc(value, MaskDigits)
	return digitRun.ReplaceAllStringFunc(value, MaskDigits)
}

func normalizeKey(key string) string {
	return keyCleaner.Replace(strings.ToLower(key))
}

// IsSensitiveKey reports whether a JSON / log field with this name must be
// hidden whatever its value: ids, credentials, message content, raw payloads.
func IsSensitiveKey(key string) bool {
	normalized := normalizeKey(key)
	if strings.HasSuffix(normalized, "id") && normalized != "databaseid" && normalized != "streamid" && normalized != "requestid" {
		return true
	}
	for _, part := range []string{"cookie", "token", "secret", "password", "passwd", "authorization", "cursor", "prekey", "otp", "phone", "session"} {
		if strings.Contains(normalized, part) {
			return true
		}
	}
	switch normalized {
	case "id", "jid", "lid", "pn", "fbid", "igid", "name", "pushname", "username", "displayname", "fullname",
		"threadname", "sendername", "url", "imageurl", "profileurl", "attachments", "payload", "body", "text",
		"caption", "message", "content", "raw", "request", "response", "data", "val", "value", "config",
		"configs", "database", "key", "identity", "identitykey", "signature", "registration", "routinginfo",
		"csrftoken", "rur", "mid", "code", "qr", "pairingcode", "email":
		return true
	default:
		return false
	}
}

// Object redacts a decoded JSON value in place and returns it.
func Object(value any) any {
	switch typed := value.(type) {
	case map[string]any:
		for key, nested := range typed {
			if IsSensitiveKey(key) {
				typed[key] = Redacted
			} else {
				typed[key] = Object(nested)
			}
		}
		return typed
	case []any:
		for index, nested := range typed {
			typed[index] = Object(nested)
		}
		return typed
	case string:
		return String(typed)
	default:
		return value
	}
}

// Line redacts one log line. A JSON object is redacted field by field; any
// other text goes through String. The result always ends with a newline.
func Line(line []byte) []byte {
	trimmed := bytes.TrimSpace(line)
	if len(trimmed) == 0 {
		return []byte("\n")
	}
	var payload map[string]any
	if err := json.Unmarshal(trimmed, &payload); err != nil {
		return append([]byte(String(string(trimmed))), '\n')
	}
	encoded, err := json.Marshal(Object(payload))
	if err != nil {
		return []byte("{\"level\":\"error\",\"message\":\"log redaction failed\"}\n")
	}
	return append(encoded, '\n')
}
