package diag

import (
	"strings"
	"testing"
	"time"
)

func TestRedactSecrets(t *testing.T) {
	tok := "11111111-1111-1111-1111-111111111111.22222222-2222-2222-2222-222222222222.abcdefghijklmnopqrstuvwxyz0123456789"
	raw := `Authorization: Bearer secret123 token=` + tok + ` {"token":"abc"}`
	got := RedactSecrets(raw, "")
	if strings.Contains(got, "secret123") || strings.Contains(got, "abcdefghijklmnopqrstuvwxyz") || strings.Contains(got, `"abc"`) {
		t.Fatalf("secret leaked: %s", got)
	}
	if got2 := RedactSecrets("literal=my-secret-value", "my-secret-value"); strings.Contains(got2, "my-secret-value") {
		t.Fatalf("literal secret leaked: %s", got2)
	}
}

func TestTestTicketSizesAndContents(t *testing.T) {
	for _, paper := range []int{58, 80} {
		data := TestTicket("POS58", paper)
		if len(data) <= 512 {
			t.Fatalf("paper %d ticket is only %d bytes; want > 512 to exercise multi-chunk USB drain", paper, len(data))
		}
		s := string(data)
		if !strings.Contains(s, "FIM DO TICKET") || !strings.Contains(s, "POS58") {
			t.Fatalf("paper %d ticket missing expected markers", paper)
		}
		// Must end with partial cut GS V 66 3.
		if got := data[len(data)-4:]; string(got) != string([]byte{0x1d, 0x56, 0x42, 0x03}) {
			t.Fatalf("paper %d missing partial cut trailer: %x", paper, got)
		}
	}
}

func TestReportFormatSummary(t *testing.T) {
	r := Report{
		GeneratedAt: time.Date(2026, 12, 30, 15, 0, 0, 0, time.UTC),
		Version:     "0.3.2",
		Host:        "caixa",
		OS:          "linux",
		Arch:        "amd64",
		Findings: []Finding{
			{Severity: OK, Area: "API", Message: "ok"},
			{Severity: Warn, Area: "udev", Message: "aviso", Fix: "atualize"},
			{Severity: Error, Area: "CUPS", Message: "parado", Fix: "sudo systemctl enable --now cups"},
		},
	}
	if !r.HasErrors() {
		t.Fatal("expected HasErrors true")
	}
	out := r.Format()
	for _, want := range []string{
		"Resumo: 1 erro(s), 1 aviso(s), 1 ok",
		"[ERRO] CUPS: parado",
		"Como resolver: sudo systemctl enable --now cups",
		"[AVISO] udev: aviso",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("report missing %q:\n%s", want, out)
		}
	}
}
