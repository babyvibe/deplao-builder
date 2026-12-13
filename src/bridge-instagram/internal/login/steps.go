package login

import (
	"strings"

	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/messagix/cookies"
	"maunium.net/go/mautrix/bridgev2"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

// Step ids (igconnector names, kept so logs match upstream).
const (
	LoginStepIDCredentials  = "fi.mau.meta.instagram.credentials"
	LoginStepIDWebTwoFactor = "fi.mau.meta.instagram.web_two_factor"
	LoginStepIDWebChallenge = "fi.mau.meta.instagram.web_challenge"
	LoginStepIDInboxRetry   = "fi.mau.meta.instagram.inbox_retry"
	LoginStepIDComplete     = "fi.mau.meta.complete"
	loginStepIDCAAPassword  = "fi.mau.meta.instagram.caa.password"
	loginStepIDCAADialog    = "fi.mau.meta.instagram.caa.dialog"

	loginFieldIdentifier       = "username"
	loginFieldPassword         = "password"
	loginFieldWebTwoFactorCode = "verification_code"

	instagramWebLoggedInURLPattern = "^https://www\\.instagram\\.com/(?:direct/(?:inbox/|t/[0-9]+/)?|accounts/onetap/)?(?:\\?.*)?$"
	instagramWebLoginURL           = "https://www.instagram.com/accounts/login/"
)

// Instruction texts that carry a reason Node can translate.
const (
	msgCredentialsRejected = "Instagram didn't accept that username or password. Check your credentials and try again."
	msgRegistrationOffered = "Instagram offered to create a new account for those details instead of signing in. Check that you're using the username or email of your Instagram account."
)

// instructionReasons maps the English instructions to stable ids (step
// "reason"), so the UI shows its own Vietnamese text.
var instructionReasons = map[string]string{
	msgCredentialsRejected: "credentials_rejected",
	msgRegistrationOffered: "registration_offered",
	"Enter both your Instagram email or username and password.":                                                                                         "credentials_missing",
	"This Instagram login session expired. Start the login again.":                                                                                      "session_expired",
	"The request did not complete on this device. Please try again.":                                                                                    "request_failed",
	"Instagram did not return the security state needed to continue. Please try again.":                                                                 "security_state_missing",
	"Instagram couldn't sign you in. Check your account in Instagram before trying again.":                                                              "login_rejected",
	"That profile uses two-factor authentication. Log in with its own username and password to continue.":                                               "profile_two_factor",
	"Instagram didn't let Deplao switch to that profile. Log in with its own username and password to continue.":                                        "profile_switch_failed",
	"Enter the verification code to continue.":                                                                                                          "code_required",
	"The request did not complete on this device. Enter a fresh verification code and try again.":                                                       "code_request_failed",
	"Instagram rejected that code. A fresh SMS code was requested. Enter it when it arrives.":                                                           "code_resent",
	"Instagram did not accept that code. Check that it is the latest code from Instagram, then try again.":                                              "code_rejected",
	"Enter the verification code from your authenticator app.":                                                                                          "code_totp",
	"Enter the verification code Instagram sent to your email.":                                                                                         "code_email",
	"Enter the verification code Instagram sent to your phone by WhatsApp or SMS.":                                                                      "code_sms_or_whatsapp",
	"Enter the verification code Instagram sent to your phone by SMS.":                                                                                  "code_sms",
	"Enter the verification code Instagram sent to your WhatsApp.":                                                                                      "code_whatsapp",
	"Enter your Instagram verification code.":                                                                                                           "code_generic",
	"Your device couldn't load the Instagram inbox. Check your connection and retry to finish signing in.":                                              "inbox_retry",
	"Instagram couldn't sign you in here. Sign in on Instagram's page instead, then your login will continue here.":                                     "web_login",
	"Instagram needs you to finish a verification step. Complete it in the window (you may need to sign in again), then your login will continue here.": "web_challenge",
}

func cookieListToFields(names []cookies.MetaCookieName, domain string, required bool) []bridgev2.LoginCookieField {
	fields := make([]bridgev2.LoginCookieField, len(names))
	for i, name := range names {
		fields[i] = bridgev2.LoginCookieField{
			ID:       string(name),
			Required: required,
			Sources: []bridgev2.LoginCookieFieldSource{{
				Type:         bridgev2.LoginCookieTypeCookie,
				Name:         string(name),
				CookieDomain: domain,
			}},
		}
	}
	return fields
}

func instagramCredentialsStep(instructions string) *bridgev2.LoginStep {
	return &bridgev2.LoginStep{
		Type:         bridgev2.LoginStepTypeUserInput,
		StepID:       LoginStepIDCredentials,
		Instructions: instructions,
		UserInputParams: &bridgev2.LoginUserInputParams{
			Fields: []bridgev2.LoginInputDataField{
				{
					Type:        bridgev2.LoginInputFieldTypeUsername,
					ID:          loginFieldIdentifier,
					Name:        "Email or username",
					Description: "The email address or username for your Instagram account.",
				},
				{
					Type:        bridgev2.LoginInputFieldTypePassword,
					ID:          loginFieldPassword,
					Name:        "Password",
					Description: "Your Instagram password.",
				},
			},
		},
	}
}

func instagramWebTwoFactorStep(challenge *instameow.InstagramWebTwoFactorChallenge, instructions string) *bridgev2.LoginStep {
	if instructions == "" {
		switch {
		case challenge != nil && challenge.TOTP:
			instructions = "Enter the verification code from your authenticator app."
		case challenge != nil && challenge.Email:
			instructions = "Enter the verification code Instagram sent to your email."
		case challenge != nil && challenge.SMSOrWhatsApp:
			instructions = "Enter the verification code Instagram sent to your phone by WhatsApp or SMS."
		case challenge != nil && challenge.SMS:
			instructions = "Enter the verification code Instagram sent to your phone by SMS."
		case challenge != nil && challenge.WhatsApp:
			instructions = "Enter the verification code Instagram sent to your WhatsApp."
		default:
			instructions = "Enter your Instagram verification code."
		}
	}
	return &bridgev2.LoginStep{
		Type:         bridgev2.LoginStepTypeUserInput,
		StepID:       LoginStepIDWebTwoFactor,
		Instructions: instructions,
		UserInputParams: &bridgev2.LoginUserInputParams{
			Fields: []bridgev2.LoginInputDataField{{
				Type:        bridgev2.LoginInputFieldType2FACode,
				ID:          loginFieldWebTwoFactorCode,
				Name:        "Verification code",
				Description: "The verification code for your Instagram account.",
			}},
		},
	}
}

func instagramInboxRetryStep() *bridgev2.LoginStep {
	return &bridgev2.LoginStep{
		Type:         bridgev2.LoginStepTypeUserInput,
		StepID:       LoginStepIDInboxRetry,
		Instructions: "Your device couldn't load the Instagram inbox. Check your connection and retry to finish signing in.",
		UserInputParams: &bridgev2.LoginUserInputParams{Fields: []bridgev2.LoginInputDataField{{
			Type: bridgev2.LoginInputFieldTypeSelect, ID: "retry", Name: "Finish signing in",
			Options: []string{"Retry loading inbox"},
		}}},
	}
}

// ConvertStep turns a bridgev2 step into the contract shape.
func ConvertStep(step *bridgev2.LoginStep) *igjson.LoginStep {
	if step == nil {
		return nil
	}
	out := &igjson.LoginStep{
		Type:         string(step.Type),
		StepID:       step.StepID,
		Instructions: step.Instructions,
		Reason:       instructionReasons[step.Instructions],
	}
	if p := step.UserInputParams; p != nil {
		in := &igjson.LoginUserInput{CanCancel: p.CanCancel, Fields: make([]igjson.LoginField, 0, len(p.Fields))}
		for _, field := range p.Fields {
			in.Fields = append(in.Fields, igjson.LoginField{
				ID: field.ID, Name: field.Name, Description: field.Description, Type: string(field.Type),
				DefaultValue: field.DefaultValue, Placeholder: field.Placeholder, Optional: field.Optional,
				Pattern: field.Pattern, MinLength: field.MinLength, MaxLength: field.MaxLength, Options: field.Options,
			})
		}
		for _, att := range p.Attachments {
			if att == nil {
				continue
			}
			in.Attachments = append(in.Attachments, igjson.LoginAttachment{
				Type: string(att.Type), Filename: att.FileName, Content: att.Content,
				Info: igjson.LoginAttachmentInfo{MimeType: att.Info.MimeType, Width: att.Info.Width, Height: att.Info.Height},
			})
		}
		out.UserInput = in
	}
	if p := step.DisplayAndWaitParams; p != nil {
		out.DisplayAndWait = &igjson.LoginDisplayAndWait{Type: string(p.Type), Data: p.Data, ImageURL: p.ImageURL, CanCancel: p.CanCancel}
	}
	if p := step.CookiesParams; p != nil {
		c := &igjson.LoginCookies{
			Kind: cookiesKind(step), URL: p.URL, UserAgent: p.UserAgent,
			ExtractJS: p.ExtractJS, WaitForURLPattern: p.WaitForURLPattern,
		}
		for _, field := range p.Fields {
			converted := igjson.LoginCookieField{ID: field.ID, Required: field.Required}
			for _, src := range field.Sources {
				converted.Sources = append(converted.Sources, igjson.LoginCookieSource{
					Type: string(src.Type), Name: src.Name, CookieDomain: src.CookieDomain, RequestURLRegex: src.RequestURLRegex,
				})
			}
			c.Fields = append(c.Fields, converted)
		}
		out.Cookies = c
	}
	return out
}

func cookiesKind(step *bridgev2.LoginStep) string {
	switch {
	case step.StepID == instameow.InstagramWebCaptchaStepID || (step.CookiesParams != nil && step.CookiesParams.ExtractJS != ""):
		return igjson.CookiesKindCaptcha
	case step.CookiesParams != nil && strings.HasPrefix(step.CookiesParams.URL, instagramWebLoginURL):
		return igjson.CookiesKindWebLogin
	default:
		return igjson.CookiesKindWebChallenge
	}
}
