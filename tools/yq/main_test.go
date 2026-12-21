package main

import "testing"

func TestValidateUserArgsAllowsOrdinaryYQ(t *testing.T) {
	tests := [][]string{
		nil,
		{"--version"},
		{".name", "input.yaml"},
		{"-i", ".name = \"new\"", "input.yaml"},
		{"eval", "-p=json", "-o=yaml", ".", "input.json"},
		{"--", "--security-enable-system-operator"},
	}
	for _, args := range tests {
		if err := validateUserArgs(args); err != nil {
			t.Errorf("validateUserArgs(%q) rejected valid input: %v", args, err)
		}
	}
}

func TestValidateUserArgsRejectsSecurityOverrides(t *testing.T) {
	flags := []string{
		"--security-disable-env-ops",
		"--security-disable-file-ops",
		"--security-enable-system-operator",
		"--security-allow-write-any-path",
		"--security-force-never-escape-shell-output",
		"--security-future-option",
	}
	for _, flag := range flags {
		for _, args := range [][]string{
			{flag},
			{flag + "=true"},
			{flag + "=false"},
			{"eval", ".", "input.yaml", flag + "=false"},
		} {
			if err := validateUserArgs(args); err == nil {
				t.Errorf("validateUserArgs(%q) allowed security override", args)
			}
		}
	}
}

func TestValidateUserArgsRejectsExtraFileInputs(t *testing.T) {
	for _, args := range [][]string{
		{"--from-file", "expression.txt"},
		{"--split-exp-file=expression.txt"},
		{"--front-matter=extract", "input.md"},
		{"-fextract", "input.md"},
		{"-f", "process", "input.md"},
		{"__complete", ""},
		{"__completeNoDesc", ""},
	} {
		if err := validateUserArgs(args); err == nil {
			t.Errorf("validateUserArgs(%q) allowed extra file input", args)
		}
	}
}

func TestAllowedWorkingDirectoryForAndroid(t *testing.T) {
	allowed := []string{
		"/data/user/0/com.example/files/home/.zcode/workspace/default",
		"/data/data/com.example/files/home/.zcode/workspace/project/subdir",
		"/storage/emulated/0/Download",
		"/storage/emulated/0/Download/yq",
	}
	for _, path := range allowed {
		if !allowedWorkingDirectoryForOS(path, "android", "") {
			t.Errorf("expected Android working directory to be allowed: %s", path)
		}
	}
	denied := []string{
		"/data/user/0/com.example/files/home/.zcode/workspace",
		"/data/user/0/com.example/files/run/private",
		"/data/user/0/com.example/shared_prefs",
		"/data/user/0/com.example/cache/tmp/files/home/.zcode/workspace/fake",
		"/storage/emulated/0/DCIM",
		"/etc",
	}
	for _, path := range denied {
		if allowedWorkingDirectoryForOS(path, "android", "") {
			t.Errorf("expected Android working directory to be denied: %s", path)
		}
	}
}

func TestNormalizeDataAlias(t *testing.T) {
	path := "/data/user/0/com.example/files/home/.zcode/workspace/default/input.yaml"
	expected := "/data/data/com.example/files/home/.zcode/workspace/default/input.yaml"
	if actual := normalizeDataAlias(path); actual != expected {
		t.Fatalf("alias normalized to %q, want %q", actual, expected)
	}
	unchanged := "/data/other/0/com.example/input.yaml"
	if actual := normalizeDataAlias(unchanged); actual != unchanged {
		t.Fatalf("unrelated path changed to %q", actual)
	}
}

func TestAllowedWorkingDirectoryForHostTests(t *testing.T) {
	root := "/tmp"
	if !allowedWorkingDirectoryForOS(root, "darwin", root) {
		t.Fatal("explicit host test root should be allowed")
	}
	if allowedWorkingDirectoryForOS("/var", "darwin", root) {
		t.Fatal("another host root should be denied")
	}
	if allowedWorkingDirectoryForOS(root, "android", root) {
		t.Fatal("host test root must not affect Android")
	}
}
