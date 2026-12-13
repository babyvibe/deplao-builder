package redact

import (
	"bytes"
	"strings"
	"testing"
)

func TestStringMasksSecrets(t *testing.T) {
	cases := []struct {
		in      string
		leaks   []string
		mustSee []string
	}{
		{"cookie c_user=100012345; xs=abc%3Adef; sessionid=XYZ123", []string{"100012345", "abc%3Adef", "XYZ123"}, []string{"c_user=" + Redacted}},
		{"ds_user_id=5512; csrftoken=zzval; rur=\"LDC\"; mid=Zm9v", []string{"5512", "zzval", "LDC", "Zm9v"}, nil},
		{"Authorization: Bearer abc.def.ghi", []string{"abc.def.ghi"}, []string{Redacted}},
		{`{"authorization":"IGT:2:eyJzZXNz"}`, []string{"eyJzZXNz"}, nil},
		{"sent token bearer QWxhZGRpbjpvcGVu", []string{"QWxhZGRpbjpvcGVu"}, nil},
		{"blob " + strings.Repeat("QUJD", 20), []string{strings.Repeat("QUJD", 20)}, []string{Redacted}},
		{"user 84912345678 wrote", []string{"84912345678"}, []string{"***678"}},
		{"call +84 912 345 678 now", []string{"912 345"}, []string{"***678"}},
		{"local 0912 345 678", []string{"0912 345"}, []string{"***678"}},
		{"jid 84912345678@s.whatsapp.net", []string{"84912345678"}, []string{"***678@s.whatsapp.net"}},
		{"GET https://cdn.example/x.jpg?oh=secret&oe=1", []string{"secret"}, []string{"https://cdn.example/x.jpg?" + Redacted}},
		{"<message id=\"1\">hi</message>", []string{"hi"}, nil},
		{"id 0d6c4a8e-3b1f-4c2d-9e8f-123456789abc", []string{"0d6c4a8e"}, nil},
	}
	for _, c := range cases {
		out := String(c.in)
		for _, leak := range c.leaks {
			if strings.Contains(out, leak) {
				t.Errorf("String(%q) = %q leaks %q", c.in, out, leak)
			}
		}
		for _, want := range c.mustSee {
			if !strings.Contains(out, want) {
				t.Errorf("String(%q) = %q, want it to contain %q", c.in, out, want)
			}
		}
	}
	if got := String("connected in 120 ms"); got != "connected in 120 ms" {
		t.Errorf("harmless text changed: %q", got)
	}
}

func TestMaskDigits(t *testing.T) {
	if got := MaskDigits("+84 912 345 678"); got != "***678" {
		t.Fatalf("MaskDigits = %q", got)
	}
	if got := MaskDigits("12"); got != "***" {
		t.Fatalf("MaskDigits short = %q", got)
	}
}

func TestLineRedactsJSONFields(t *testing.T) {
	out := string(Line([]byte(`{"level":"info","chatId":"84912345678@s.whatsapp.net","text":"hello there","password":"p","count":3,"note":"sessionid=abc"}`)))
	for _, leak := range []string{"84912345678", "hello there", `"p"`, "abc"} {
		if strings.Contains(out, leak) {
			t.Fatalf("Line leaked %q: %s", leak, out)
		}
	}
	if !strings.Contains(out, `"count":3`) || !strings.HasSuffix(out, "\n") {
		t.Fatalf("Line dropped safe data: %s", out)
	}
}

func TestWriterBuffersAndDropsOversizedLines(t *testing.T) {
	var out bytes.Buffer
	w := NewWriter(&out)
	_, _ = w.Write([]byte(`{"message":"a","token":`))
	_, _ = w.Write([]byte("\"secret\"}\nplain c_user=123456789\n"))
	_, _ = w.Write([]byte(strings.Repeat("x", MaxLogLineBytes+10)))
	_, _ = w.Write([]byte("tail-of-oversized\nafter\n"))
	got := out.String()
	if strings.Contains(got, "secret") || strings.Contains(got, "123456789") || strings.Contains(got, "tail-of-oversized") {
		t.Fatalf("writer leaked: %s", got)
	}
	if !strings.Contains(got, "discarded oversized") || !strings.Contains(got, "after\n") {
		t.Fatalf("writer output unexpected: %s", got)
	}
}

func TestLoggerAlwaysRedacts(t *testing.T) {
	var out bytes.Buffer
	log := NewLogger(&out, "test")
	log.Log(LevelInfo, "login for +84 912 345 678", Fields{"cookie": "c_user=1", "attempt": 2})
	log.Debugf("hidden at info level")
	got := out.String()
	if strings.Contains(got, "912 345") || strings.Contains(got, "c_user=1") || strings.Contains(got, "hidden") {
		t.Fatalf("logger leaked: %s", got)
	}
	if !strings.Contains(got, `"attempt":2`) || !strings.Contains(got, `"component":"test"`) {
		t.Fatalf("logger output: %s", got)
	}
	var nilLogger *Logger
	nilLogger.Infof("no panic")
}
