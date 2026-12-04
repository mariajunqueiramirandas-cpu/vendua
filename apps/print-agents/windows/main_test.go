package main

import "testing"

func TestPanelURL(t *testing.T) {
	cases := []struct {
		base, want string
	}{
		{"https://painel.vendua.com.br", "https://painel.vendua.com.br/admin/"},
		{"https://painel.vendua.com.br/", "https://painel.vendua.com.br/admin/"},
		{"http://localhost:8787", "http://localhost:8787/admin/"},
	}
	for _, tc := range cases {
		if got := panelURL(tc.base); got != tc.want {
			t.Errorf("panelURL(%q) = %q, want %q", tc.base, got, tc.want)
		}
	}
}

func TestShouldOpenPanelOnStartup(t *testing.T) {
	cases := []struct {
		name        string
		goos        string
		headless    bool
		noOpenPanel bool
		firstRun    bool
		want        bool
	}{
		{"windows normal startup", "windows", false, false, false, true},
		{"windows first run opens pairing page instead", "windows", false, false, true, false},
		{"windows headless", "windows", true, false, false, false},
		{"windows opt-out flag", "windows", false, true, false, false},
		{"linux normal startup", "linux", false, false, false, true},
		{"linux first run opens pairing page instead", "linux", false, false, true, false},
		{"linux headless", "linux", true, false, false, false},
		{"linux opt-out flag", "linux", false, true, false, false},
		{"darwin", "darwin", false, false, false, false},
	}
	for _, tc := range cases {
		if got := shouldOpenPanelOnStartup(tc.goos, tc.headless, tc.noOpenPanel, tc.firstRun); got != tc.want {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}
