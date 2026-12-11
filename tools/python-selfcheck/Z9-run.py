# Z9 收尾：把上面所有份跑一遍，打一本账。
#
# 这个文件放在最后（按文件名排序最后跑）：它调 run_checks() 执行前面所有份登记的检查。
# 在这里也顺便验几件「跑完一遍之后还得成立」的事：护栏还在、被禁的模块还是导不进。

section("跑一遍、记一笔")


@check("跑完所有检查之后，护栏还在（没有被前面的检查改坏）")
def final_guard():
    if not ON_DEVICE:
        raise Skip("只在设备上跑（电脑上直接跑时没有封存）")
    import importlib._bootstrap
    for name in ("ctypes", "gc", "_interpreters"):
        try:
            __import__(name)
            raise AssertionError(f"{name} 居然导得进来")
        except ImportError:
            pass
    try:
        importlib._bootstrap.__import__("_interpreters", None, None, None, 0)
        raise AssertionError("绕开导入检查也导进了 _interpreters")
    except ImportError:
        pass


@check("跑完所有检查之后，临时东西都在自检自己的目录里（不在主目录里乱放）")
def final_workdir():
    home = os.environ["HOME"]
    # WORK 自己就是主目录下的一个 zc-selfcheck- 目录（python_run 只让在允许的地方写）：它一个可以，它外面不许留东西。
    real_work = os.path.realpath(WORK)
    stray = [name for name in os.listdir(home)
             if name.startswith(("zc-selfcheck-", "zc-nd", "zc-part"))
             and os.path.realpath(os.path.join(home, name)) != real_work
             and not os.path.realpath(os.path.join(home, name)).startswith(real_work + os.sep)]
    ok(not stray, f"主目录里有自检留下的东西：{stray[:5]}")
    print(f"      自检自己的目录里留了 {len(os.listdir(WORK))} 项，主目录里没有多出来的")


# 最后一步：把前面登记的所有检查跑一遍（包含上面这两条，也包含本文件里的，按定义顺序）。
_bad = run_checks()
shutil.rmtree(WORK, ignore_errors=True)
if _bad:
    print(f"自检没全过：有 {_bad} 条没过或者出错，见上面标 ✗ 的那些")
    raise SystemExit(1)
print(f"全部通过：{len(CHECKS)} 条检查（含各份自己的对照）")
