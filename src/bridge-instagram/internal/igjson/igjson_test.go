package igjson

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func roundTrip[T any](t *testing.T, in T) {
	t.Helper()
	raw, err := json.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	var out T
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(in, out) {
		t.Fatalf("round trip changed the value:\n%#v\n%#v", in, out)
	}
}

func TestMessageRoundTrip(t *testing.T) {
	ref := AttachmentRef{ThreadID: "340282366841710300949128", MessageID: "mid.$cAAA", Index: 0, AttachmentID: "990", MediaID: "3141_1", Shortcode: "C0dE", ReelIDs: []string{"1"}, Source: "share"}
	msg := Message{
		ID: "mid.$cAAA", ThreadID: "340282366841710300949128", SenderID: "17841400000000001", SenderIGID: "1001",
		SenderName: "Shop", IsSelf: true, Timestamp: 1765500000000, OTID: "7000000000000000001", Kind: KindShare,
		Text: "xem nè", Mentions: []Mention{{UserID: "1002", Offset: 0, Length: 4, Type: "person"}},
		ReplyTo:   &ReplyRef{MessageID: "mid.$prev", SenderID: "1002", Text: "hi", Kind: KindText},
		Reactions: []Reaction{{SenderID: "1002", Emoji: "❤️", Timestamp: 1765500000500}},
		Share: &Share{Type: "reel", Title: "t", Caption: "c", TargetURL: "https://www.instagram.com/reel/C0dE/",
			Preview: &Attachment{Kind: "image", Ref: ref, URL: "https://cdn/p.jpg", Width: 640, Height: 1136},
			Buttons: []ShareButton{{Title: "Xem", URL: "https://x", Type: "open"}},
			Media:   []Attachment{{Kind: "video", Ref: ref, URL: "https://cdn/v.mp4", Mime: "video/mp4", DurationMs: 12000}}},
		Raven: &Raven{ViewMode: "view_once", Expired: true, Attachment: &Attachment{Kind: "image", Ref: ref}},
		Attachments: []Attachment{{Kind: "voice", Ref: ref, URL: "https://cdn/a.mp4", Mime: "audio/mp4", DurationMs: 3200,
			Waveform: []float64{0, 0.5, 1}, URLExpiresAt: 1765600000000}},
		Admin:       &AdminText{Text: "x named the group", Links: []string{"https://x"}},
		IsForwarded: true, IsPinned: true, IsAI: true, EditCount: 2, EditedAt: 1765500001000,
		ExpiresAt: 1765586400000, ViewExpiresAt: 1765500100000, UnsupportedType: "SlideMessageFoo",
	}
	roundTrip(t, msg)
	roundTrip(t, MessageEvent{Message: msg, Source: "live"})
	raw, _ := json.Marshal(msg)
	for _, key := range []string{`"threadId"`, `"senderId"`, `"otid"`, `"waveform"`, `"viewMode"`, `"replyTo"`} {
		if !strings.Contains(string(raw), key) {
			t.Errorf("JSON misses %s", key)
		}
	}
}

func TestThreadRoundTrip(t *testing.T) {
	thread := Thread{
		ID: "340282366841710300949128", IGThreadID: "340282366841710300949128000", IsGroup: true, Name: "Nhóm",
		AvatarURL: "https://cdn/g.jpg", Folder: FolderPending, AdminIDs: []string{"1001"},
		Participants: []Participant{{ID: "17841400000000001", IGID: "1001", Username: "shop.demo", FullName: "Shop",
			IsSelf: true, IsAdmin: true, IsVerified: true, IsPrivate: true, ReadAt: 1765500000000}},
		LastActivity: 1765500000000, LastMessage: &Message{ID: "mid.$1", ThreadID: "340282366841710300949128", Kind: KindText, Text: "a"},
		UnreadCount: 3, MarkedUnread: true, MutedUntil: -1, Pinned: true, ReadWatermark: 1765500000000, CanReply: true, DisappearingSec: 86400,
	}
	roundTrip(t, thread)
	roundTrip(t, BackfillBatchEvent{Kind: "mailbox", Threads: []Thread{thread}, Cursor: "abc", HasMore: true})
	roundTrip(t, GroupEvent{ThreadID: thread.ID, ActorID: "1001", UserIDs: []string{"1002"}, IsAdmin: true})
}

func TestLoginRoundTrip(t *testing.T) {
	res := LoginResult{
		Step: &LoginStep{Type: StepTypeUserInput, StepID: "fi.mau.meta.instagram.web_two_factor", Instructions: "Enter", Reason: "code_sms",
			UserInput: &LoginUserInput{CanCancel: true, Fields: []LoginField{{ID: "verification_code", Name: "Code", Type: "2fa_code", MinLength: 6, MaxLength: 8, Options: []string{"a"}}},
				Attachments: []LoginAttachment{{Type: "m.image", Filename: "qr.png", Content: []byte{1, 2}, Info: LoginAttachmentInfo{MimeType: "image/png", Width: 1, Height: 1}}}},
			DisplayAndWait: &LoginDisplayAndWait{Type: "nothing", CanCancel: true},
			Cookies: &LoginCookies{Kind: CookiesKindWebChallenge, URL: "https://www.instagram.com/challenge/", WaitForURLPattern: "^x$",
				Fields: []LoginCookieField{{ID: "sessionid", Required: true, Sources: []LoginCookieSource{{Type: "cookie", Name: "sessionid", CookieDomain: "instagram.com"}}}}},
		},
		Account: &LoginAccount{IGID: "1001", FBID: "1784", Username: "shop.demo", FullName: "Shop", AvatarURL: "https://cdn/a.jpg"},
		State:   json.RawMessage(`{"v":1,"igid":"1001"}`),
	}
	roundTrip(t, res)
	raw, _ := json.Marshal(res.Step)
	for _, key := range []string{`"step_id"`, `"user_input"`, `"can_cancel"`, `"display_and_wait"`, `"wait_for_url_pattern"`, `"cookie_domain"`} {
		if !strings.Contains(string(raw), key) {
			t.Errorf("step JSON misses %s (Messenger wizard shape)", key)
		}
	}
}

func TestSessionEventShapes(t *testing.T) {
	roundTrip(t, ConnectedEvent{SubscribedSeqID: 1, LatestSeqID: 2, CatchingUp: true})
	roundTrip(t, DisconnectedEvent{Error: "x", FailureCount: 3, WillRetry: true})
	roundTrip(t, CheckpointEvent{Reason: "checkpoint_required", Code: "CHECKPOINT", URL: "https://x", RecheckInMs: 300000})
	roundTrip(t, Status{Status: StatusConnected, LoggedIn: true, Connected: true, IGID: "1001", SeqID: 9, HasProxy: true, LoginActive: true})
}
