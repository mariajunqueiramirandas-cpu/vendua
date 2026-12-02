package platform

import (
	"errors"
	"slices"
	"strings"
	"testing"
)

func winJoin(parts ...string) string {
	return strings.Join(parts, `\`)
}

func TestCheckWebURL(t *testing.T) {
	for _, good := range []string{
		"https://painel.vendua.com.br/admin/",
		"http://localhost:8787/admin/impressoras/parear?code=ABCD-1234",
	} {
		if err := checkWebURL(good); err != nil {
			t.Errorf("checkWebURL(%q) = %v, want nil", good, err)
		}
	}
	for _, bad := range []string{
		"",
		"file:///C:/Windows/win.ini",
		"javascript:alert(1)",
		"https://",
		"http:painel.vendua.com.br",
		"cmd.exe",
	} {
		if err := checkWebURL(bad); err == nil {
			t.Errorf("checkWebURL(%q) = nil, want error", bad)
		}
	}
}

func TestCleanExePath(t *testing.T) {
	cases := []struct {
		in, want string
	}{
		{`C:\Program Files\Google\Chrome\Application\chrome.exe`, `C:\Program Files\Google\Chrome\Application\chrome.exe`},
		{`  "C:\Program Files\Google\Chrome\Application\chrome.exe"  `, `C:\Program Files\Google\Chrome\Application\chrome.exe`},
		{`""`, ""},
		{"   ", ""},
	}
	for _, tc := range cases {
		if got := cleanExePath(tc.in); got != tc.want {
			t.Errorf("cleanExePath(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestChromeCandidatesOrderAndDedup(t *testing.T) {
	env := map[string]string{
		"ProgramFiles":      `C:\Program Files`,
		"ProgramFiles(x86)": `C:\Program Files (x86)`,
		"LOCALAPPDATA":      `C:\Users\Loja\AppData\Local`,
	}
	got := chromeCandidates(
		[]string{
			`"C:\Program Files\Google\Chrome\Application\chrome.exe"`,
			`D:\Custom\Chrome\chrome.exe`,
			"  ",
		},
		func(k string) string { return env[k] },
		winJoin,
	)
	want := []string{
		`C:\Program Files\Google\Chrome\Application\chrome.exe`,
		`D:\Custom\Chrome\chrome.exe`,
		`C:\Program Files (x86)\Google\Chrome\Application\chrome.exe`,
		`C:\Users\Loja\AppData\Local\Google\Chrome\Application\chrome.exe`,
	}
	if !slices.Equal(got, want) {
		t.Fatalf("candidates =\n  %q\nwant\n  %q", got, want)
	}
}

func TestChromeCandidatesSkipsEmptyEnv(t *testing.T) {
	got := chromeCandidates(nil, func(string) string { return "" }, winJoin)
	if len(got) != 0 {
		t.Fatalf("candidates = %q, want empty", got)
	}
}

func TestResolveChrome(t *testing.T) {
	stale := `C:\Old\chrome.exe`
	installed := `C:\Program Files\Google\Chrome\Application\chrome.exe`
	onPath := `C:\Tools\chrome.exe`

	t.Run("skips stale registry path and uses first existing install", func(t *testing.T) {
		got := resolveChrome(
			[]string{stale, installed},
			func(p string) bool { return p == installed },
			func(string) (string, error) { return onPath, nil },
		)
		if got != installed {
			t.Fatalf("got %q, want %q", got, installed)
		}
	})

	t.Run("falls back to PATH when no standard candidate exists", func(t *testing.T) {
		got := resolveChrome(
			[]string{stale},
			func(p string) bool { return p == onPath },
			func(string) (string, error) { return onPath, nil },
		)
		if got != onPath {
			t.Fatalf("got %q, want %q", got, onPath)
		}
	})

	t.Run("returns empty when Chrome is not installed", func(t *testing.T) {
		got := resolveChrome(
			[]string{stale, installed},
			func(string) bool { return false },
			func(string) (string, error) { return "", errors.New("not found") },
		)
		if got != "" {
			t.Fatalf("got %q, want empty", got)
		}
	})
}
