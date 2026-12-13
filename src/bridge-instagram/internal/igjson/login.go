// Package igjson holds the JSON shapes of the Instagram bridge contract
// (docs/bridges/instagram-rpc.md): login steps, session events, messages,
// attachments, threads and participants. Ids are strings, times unix ms.
package igjson

import "encoding/json"

// Login step types. They match the Messenger native login wizard
// (NativeLoginIpcStep in src/ui/lib/ipc.ts) so the same UI renders them.
const (
	StepTypeUserInput      = "user_input"
	StepTypeDisplayAndWait = "display_and_wait"
	StepTypeCookies        = "cookies"
	StepTypeComplete       = "complete"
)

// Cookie step kinds: what Node does with the verification window.
const (
	// CookiesKindWebChallenge: open URL, wait until the page matches
	// wait_for_url_pattern, then submit the listed instagram.com cookies.
	CookiesKindWebChallenge = "web_challenge"
	// CookiesKindWebLogin: same as web_challenge, starting on the login page
	// after Instagram rejected the password flow twice.
	CookiesKindWebLogin = "web_login"
	// CookiesKindCaptcha: open URL with user_agent, run extract_js and submit
	// the object it resolves to ({captcha_token, captcha_user_agent}).
	CookiesKindCaptcha = "captcha"
)

// LoginStep is one wizard step. Field names follow bridgev2.LoginStep.
type LoginStep struct {
	Type         string `json:"type"`
	StepID       string `json:"step_id"`
	Instructions string `json:"instructions"`
	// Reason is a stable id of the instructions variant (credentials_rejected,
	// code_resent, ...) so the UI can show its own text; "" when none.
	Reason         string               `json:"reason,omitempty"`
	UserInput      *LoginUserInput      `json:"user_input,omitempty"`
	DisplayAndWait *LoginDisplayAndWait `json:"display_and_wait,omitempty"`
	Cookies        *LoginCookies        `json:"cookies,omitempty"`
}

type LoginUserInput struct {
	Fields      []LoginField      `json:"fields"`
	Attachments []LoginAttachment `json:"attachments,omitempty"`
	// CanCancel: loginBack leaves this step for another verification method.
	CanCancel bool `json:"can_cancel,omitempty"`
}

// LoginField types: username, password, 2fa_code, email, phone_number,
// token, url, domain, select (bridgev2.LoginInputFieldType).
type LoginField struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Description  string   `json:"description,omitempty"`
	Type         string   `json:"type"`
	DefaultValue string   `json:"default_value,omitempty"`
	Placeholder  string   `json:"placeholder,omitempty"`
	Optional     bool     `json:"optional,omitempty"`
	Pattern      string   `json:"pattern,omitempty"`
	MinLength    int      `json:"min_length,omitempty"`
	MaxLength    int      `json:"max_length,omitempty"`
	Options      []string `json:"options,omitempty"`
}

type LoginAttachment struct {
	Type     string              `json:"type,omitempty"`
	Filename string              `json:"filename,omitempty"`
	Content  []byte              `json:"content,omitempty"` // base64 in JSON
	Info     LoginAttachmentInfo `json:"info,omitempty"`
}

type LoginAttachmentInfo struct {
	MimeType string `json:"mimetype,omitempty"`
	Width    int    `json:"w,omitempty"`
	Height   int    `json:"h,omitempty"`
}

// LoginDisplayAndWait: show data (or nothing) and call loginSubmit with an
// empty input to wait for the approval; loginBack when can_cancel.
type LoginDisplayAndWait struct {
	Type      string `json:"type,omitempty"` // qr | emoji | code | nothing
	Data      string `json:"data,omitempty"`
	ImageURL  string `json:"image_url,omitempty"`
	CanCancel bool   `json:"can_cancel,omitempty"`
}

// LoginCookies is the verification window step. The user never sees the
// cookies: Node opens URL in a private session (same proxy), collects the
// values and answers with loginSubmit {stepId, input}.
type LoginCookies struct {
	Kind              string             `json:"kind"`
	URL               string             `json:"url"`
	UserAgent         string             `json:"user_agent,omitempty"`
	Fields            []LoginCookieField `json:"fields,omitempty"`
	ExtractJS         string             `json:"extract_js,omitempty"`
	WaitForURLPattern string             `json:"wait_for_url_pattern,omitempty"`
}

type LoginCookieField struct {
	ID       string              `json:"id"`
	Required bool                `json:"required"`
	Sources  []LoginCookieSource `json:"sources"`
}

type LoginCookieSource struct {
	Type            string `json:"type"` // cookie | local_storage | request_header | request_body | special
	Name            string `json:"name"`
	CookieDomain    string `json:"cookie_domain,omitempty"`
	RequestURLRegex string `json:"request_url_regex,omitempty"`
}

// LoginAccount is the account a finished login belongs to. IGID is the
// stable account id (Deplao stores accounts.zalo_id = "ig_" + IGID).
type LoginAccount struct {
	IGID      string `json:"igid"`
	FBID      string `json:"fbid,omitempty"`
	Username  string `json:"username"`
	FullName  string `json:"fullName"`
	AvatarURL string `json:"avatarUrl,omitempty"`
}

// LoginResult answers loginStart / loginSubmit / loginBack. Account and State
// are set only when Step.Type is "complete".
type LoginResult struct {
	Step    *LoginStep      `json:"step"`
	Account *LoginAccount   `json:"account,omitempty"`
	State   json.RawMessage `json:"state,omitempty"`
}
