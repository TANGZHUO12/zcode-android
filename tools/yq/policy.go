package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/spf13/cobra"
)

const testRootEnv = "ZCODE_YQ_TEST_ROOT"

func installFilePolicy(root *cobra.Command) {
	original := root.PersistentPreRunE
	root.PersistentPreRunE = func(cmd *cobra.Command, positional []string) error {
		// 原始 argv 扫描只是第一道；这里检查 Cobra 实际解析出的值，防止取值 flag 吞掉 -- 后再覆盖安全设置。
		if err := validateEffectiveSecurityFlags(cmd); err != nil {
			return err
		}
		if err := validateFileAccess(cmd, positional); err != nil {
			return err
		}
		if original != nil {
			return original(cmd, positional)
		}
		return nil
	}
}

func validateEffectiveSecurityFlags(cmd *cobra.Command) error {
	booleanRules := []struct {
		name     string
		expected bool
	}{
		{"security-disable-env-ops", true},
		{"security-disable-file-ops", true},
		{"security-enable-system-operator", false},
		{"security-allow-write-any-path", false},
		{"security-force-never-escape-shell-output", false},
	}
	for _, rule := range booleanRules {
		actual, err := cmd.Flags().GetBool(rule.name)
		if err != nil {
			return fmt.Errorf("[YQ 安全限制] 无法确认 %s 的实际值: %w", rule.name, err)
		}
		if actual != rule.expected {
			return fmt.Errorf("[YQ 安全限制] %s 的实际值必须是 %t", rule.name, rule.expected)
		}
	}
	for _, name := range []string{"front-matter", "from-file", "split-exp-file"} {
		actual, err := cmd.Flags().GetString(name)
		if err != nil {
			return fmt.Errorf("[YQ 安全限制] 无法确认 %s 的实际值: %w", name, err)
		}
		if actual != "" {
			return fmt.Errorf("[YQ 安全限制] 第一版不支持 %s，请直接传表达式并使用当前目录中的输入文件", name)
		}
	}
	return nil
}

func validateFileAccess(cmd *cobra.Command, positional []string) error {
	inplace, _ := cmd.Flags().GetBool("inplace")
	splitExpression, _ := cmd.Flags().GetString("split-exp")
	needsWorkingDirectory := inplace || splitExpression != ""

	var files []string
	for _, argument := range positional {
		if argument == "-" {
			continue
		}
		info, err := os.Lstat(argument)
		if err == nil {
			// 普通目录不会被 YQ 的 maybeFile 当输入；其它特殊文件不能静默跳过。
			// -i 下目录也加入检查，覆盖尾斜杠目录符号链接创建临时文件的情况。
			if !info.IsDir() || inplace {
				files = append(files, argument)
			}
			continue
		}
		// 不存在的绝对路径也不交给 YQ 猜测；相对的不存在参数仍可能只是表达式。
		if filepath.IsAbs(argument) {
			files = append(files, argument)
		}
	}
	if len(files) > 0 {
		needsWorkingDirectory = true
	}
	if !needsWorkingDirectory {
		return nil
	}

	cwd, err := os.Getwd()
	if err != nil {
		return fmt.Errorf("[YQ 安全限制] 无法确认当前工作目录: %w", err)
	}
	cwd, err = canonicalPath(cwd)
	if err != nil {
		return fmt.Errorf("[YQ 安全限制] 无法解析当前工作目录: %w", err)
	}
	if !allowedWorkingDirectory(cwd) {
		return fmt.Errorf("[YQ 安全限制] 文件处理只能在 App 项目工作区或 Download 的当前目录范围内进行")
	}
	for _, file := range files {
		if err := validateWorkspaceFile(cwd, file); err != nil {
			return err
		}
	}
	return nil
}

func allowedWorkingDirectory(cwd string) bool {
	return allowedWorkingDirectoryForOS(cwd, runtime.GOOS, os.Getenv(testRootEnv))
}

func allowedWorkingDirectoryForOS(cwd, goos, testRoot string) bool {
	if canonical, err := canonicalPath(cwd); err == nil {
		cwd = canonical
	} else {
		cwd = filepath.Clean(cwd)
	}
	if goos != "android" && testRoot != "" {
		root, err := canonicalPath(testRoot)
		if err == nil && pathWithin(root, cwd) {
			return true
		}
	}
	if goos != "android" {
		return false
	}
	if pathWithin("/storage/emulated/0/Download", cwd) {
		return true
	}
	// 必须是 App 私有根下直接出现的 files/home/.zcode/workspace/<项目>，不能在 cache/TMPDIR 里伪造同名后缀。
	for _, prefix := range []string{"/data/user/0/", "/data/data/"} {
		if !strings.HasPrefix(cwd, prefix) {
			continue
		}
		remainder := strings.TrimPrefix(cwd, prefix)
		packageEnd := strings.IndexByte(remainder, '/')
		if packageEnd <= 0 {
			continue
		}
		afterPackage := remainder[packageEnd:]
		const marker = "/files/home/.zcode/workspace/"
		if !strings.HasPrefix(afterPackage, marker) {
			continue
		}
		project := strings.TrimPrefix(afterPackage, marker)
		return project != "" && project != "." && project != ".."
	}
	return false
}

func validateWorkspaceFile(cwd, name string) error {
	// 不做 Abs/Clean 预处理：那会把 link/../file 的词义改掉。先用原始路径看最终对象。
	info, err := os.Lstat(name)
	if err != nil {
		return fmt.Errorf("[YQ 安全限制] 文件 %q 不可读: %w", name, err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("[YQ 安全限制] 文件 %q 是符号链接，请先把真实文件复制到当前工作目录", name)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("[YQ 安全限制] 文件 %q 不是普通文件", name)
	}
	real, err := canonicalPath(name)
	if err != nil {
		return fmt.Errorf("[YQ 安全限制] 无法解析文件 %q 的真实路径: %w", name, err)
	}
	if !pathWithin(cwd, real) {
		return fmt.Errorf("[YQ 安全限制] 文件 %q 的真实路径 %q 超出当前工作目录 %q", name, real, cwd)
	}
	if strings.HasSuffix(real, ".yq") {
		return fmt.Errorf("[YQ 安全限制] 第一版不支持 .yq 表达式文件，请直接传表达式")
	}
	return nil
}

func canonicalPath(path string) (string, error) {
	// EvalSymlinks 必须先于 Abs/Clean；Go 会按路径顺序展开符号链接，再处理 ..，与内核一致。
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	absolute, err := filepath.Abs(real)
	if err != nil {
		return "", err
	}
	return normalizeDataAlias(absolute), nil
}

// 与现有原生 guard 一致：/data/user/0 与 /data/data 是同一 App 数据位置的两种写法。
func normalizeDataAlias(path string) string {
	const user = "/data/user/0"
	if path == user {
		return "/data/data"
	}
	if strings.HasPrefix(path, user+"/") {
		return "/data/data" + strings.TrimPrefix(path, user)
	}
	return path
}

func pathWithin(root, target string) bool {
	relative, err := filepath.Rel(filepath.Clean(root), filepath.Clean(target))
	if err != nil || filepath.IsAbs(relative) {
		return false
	}
	return relative == "." || (relative != ".." && !strings.HasPrefix(relative, ".."+string(os.PathSeparator)))
}
