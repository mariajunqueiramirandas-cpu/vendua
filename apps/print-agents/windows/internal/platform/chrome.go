package platform

import "strings"

// cleanExePath trims whitespace and optional surrounding quotes from a
// registry App Paths value.
func cleanExePath(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.Trim(s, `"`)
	return strings.TrimSpace(s)
}

// chromeCandidates builds the ordered list of Windows chrome.exe paths to try:
// registry App Paths entries first, then Chrome's standard machine and per-user
// install directories.
func chromeCandidates(regPaths []string, env func(string) string, join func(...string) string) []string {
	var out []string
	seen := map[string]bool{}
	add := func(p string) {
		p = cleanExePath(p)
		if p == "" {
			return
		}
		key := strings.ToLower(p)
		if seen[key] {
			return
		}
		seen[key] = true
		out = append(out, p)
	}
	for _, p := range regPaths {
		add(p)
	}
	for _, name := range []string{"ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"} {
		if base := strings.TrimSpace(env(name)); base != "" {
			add(join(base, "Google", "Chrome", "Application", "chrome.exe"))
		}
	}
	return out
}

// resolveChrome returns the first candidate path that exists as a file,
// falling back to lookPath("chrome.exe") if none match.
func resolveChrome(candidates []string, exists func(string) bool, lookPath func(string) (string, error)) string {
	for _, p := range candidates {
		if exists(p) {
			return p
		}
	}
	if lookPath != nil {
		if p, err := lookPath("chrome.exe"); err == nil && p != "" && exists(p) {
			return p
		}
	}
	return ""
}
