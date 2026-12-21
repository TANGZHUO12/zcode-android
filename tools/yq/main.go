package main

import (
	"fmt"
	"os"
	"strings"

	command "github.com/mikefarah/yq/v4/cmd"
)

var forcedSafetyArgs = []string{
	"--security-disable-env-ops=true",
	"--security-disable-file-ops=true",
}

func validateUserArgs(args []string) error {
	if len(args) > 0 && (args[0] == "__complete" || args[0] == "__completeNoDesc") {
		return fmt.Errorf("[YQ 安全限制] 内置版本不开放 shell 内部补全入口")
	}
	parseFlags := true
	for _, arg := range args {
		if parseFlags && arg == "--" {
			parseFlags = false
			continue
		}
		if !parseFlags {
			continue
		}
		name := arg
		if index := strings.IndexByte(name, '='); index >= 0 {
			name = name[:index]
		}
		if strings.HasPrefix(name, "--security-") {
			return fmt.Errorf("[YQ 安全限制] %s 由 App 固定管理，不能由调用方修改", name)
		}
		switch name {
		case "--from-file", "--split-exp-file", "--front-matter":
			return fmt.Errorf("[YQ 安全限制] 第一版不支持 %s，请直接传表达式并使用当前目录中的输入文件", name)
		}
		if strings.HasPrefix(arg, "-f") && !strings.HasPrefix(arg, "--") {
			return fmt.Errorf("[YQ 安全限制] 第一版不支持 front-matter 及其短参数")
		}
	}
	return nil
}

func run(args []string) int {
	if err := validateUserArgs(args); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}

	cmd := command.New()
	installFilePolicy(cmd)
	commandArgs := args
	_, _, err := cmd.Find(args)
	if err != nil && (len(args) == 0 || (args[0] != "__complete" && args[0] != "__completeNoDesc")) {
		commandArgs = append([]string{"eval"}, args...)
	}
	finalArgs := make([]string, 0, len(forcedSafetyArgs)+len(commandArgs))
	finalArgs = append(finalArgs, forcedSafetyArgs...)
	finalArgs = append(finalArgs, commandArgs...)
	cmd.SetArgs(finalArgs)
	if err := cmd.Execute(); err != nil {
		return 1
	}
	return 0
}

func main() {
	os.Exit(run(os.Args[1:]))
}
