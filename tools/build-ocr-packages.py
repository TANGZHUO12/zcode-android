#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 外置 OCR 的包清单和附件（engine/cli/ocr-packages.mjs + engine/cli/ocr-support/）。
#
# 给谁用：清单里的 ocr（界面名「OCR（外置）」）——借外置 Python 3.13 运行（runtime: "python"、
# requires: "python"），模型走 PP-OCRv6 small（Apache-2.0），不用 lite / OpenRAIL，不用 OpenCV。
#
# 装的是什么（都是 PyPI / ModelScope RapidAI/RapidOCR 的公开产物；版本、字节数、sha256 逐个钉死）：
#   Python 包（PyPI cp313 / aarch64 或 py3-none-any）：
#     · rapidocrlite 5.0.0a18：原生 C++ 引擎（librapidocrlite.so，自带 ONNX 解析/推理），提供 rapidocr 模块；
#     · onnxruntime 1.32.0 + 它的声明依赖 flatbuffers 26.12.11 / packaging 26.4 / protobuf 7.37.1：
#       按本轮要求一并带齐；注：rapidocrlite 5.0.0a18 的原生 PP-OCRv6/lite 路径实际不 import Python onnxruntime，
#       但保留它以便需要时使用，且保持版本钉死；
#     · numpy 2.5.5、Pillow 13.0.0、PyYAML 6.0.5、requests 2.34.2（含 urllib3 2.8.1、charset-normalizer 3.5.3、
#       idna 3.22、certifi 2026.11.20）、tqdm 4.70.2。
#   PP-OCRv6 small 模型（det / rec / 字典，RapidAI/RapidOCR ModelScope v3.10.0 / v3.9.2，Apache-2.0）：
#     · PP-OCRv6_det_small.onnx（9,929,594 B）、PP-OCRv6_rec_small.onnx（21,234,383 B）、
#       ppocrv6_dict.txt（74,947 B）；
#     · 方向分类模型是 PP-OCRv4 mobile：ch_ppocr_mobile_v2.0_cls_mobile.onnx（585,532 B，不是 PP-OCRv6），
#       默认 use_cls=true 时显式本地路径，避免走下载分支；--no-cls 时不使用它，但文件仍在载荷里。
#
# 载荷怎么进工具目录、怎么落到项目依赖目录：
#   · 安装器用 files 格式把每个文件下载、校验后原样落到工具目录 files/cli/ocr/ 下：
#       payload/wheels/<wheel 文件名>、payload/models/<模型文件名>；
#     support 里的 bin/ocr_main.py、payload.json、PAYLOAD.md、SOURCES.txt、LICENSES/ 也叠进工具目录。
#   · 工具目录只读；首次在某个项目运行时，bin/ocr_main.py 用标准库把 wheel 安全解压到
#       $ZCODE_CLI_DEPS/site-packages（清单条目 depsSubdir: "ocr-site"；换项目/清理后离线重新解压），
#     并把 4 个模型落到 site-packages/rapidocr/models/ppocrv6_small/，同样离线。
#   · rapidocrlite wheel 里自带的 rapidocr/models/lite/（Indra OCR，OpenRAIL-M）在解压时明确排除，
#     不落到项目依赖目录、不加载；载荷里仍保留上游 wheel 原字节（连同其许可文本一起放 LICENSES/）。
#
# 来源（2026-12-20 实测）：PyPI 官方 files.pythonhosted.org + 清华 / 阿里云 / 腾讯云 / 华为云 PyPI 镜像
# （每个 wheel 5 个来源，逐个核过 200 / 字节数一致）；模型走 ModelScope RapidAI/RapidOCR 的 v3.10.0 / v3.9.2
# 两个版本的 www / 裸域（每个模型 4 个来源，sha256 两版一致）。
#
# 许可全文：每个 wheel 里的许可 / NOTICE / COPYING 都从 wheel 自取；PP-OCRv6 模型附 PaddleOCR 的 LICENSE
# （Apache-2.0，取自 PaddlePaddle/PaddleOCR main/LICENSE，字节数和 sha256 钉在下面）；SOURCES.txt 写清模型来源。
#
#   python3 -I tools/build-ocr-packages.py            生成（缓存里没有的文件从公开源下载到专用目录）
#   python3 -I tools/build-ocr-packages.py --check    只核对、不联网：缓存、生成物、附件目录一致
#
# 下载缓存固定在 ~/.zcode-android/deps-cache/ocr-py313/（环境变量 ZCODE_DEPS_CACHE 可改；只往这一个专用目录写）。
import argparse
import hashlib
import io
import json
import os
import stat
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = (
    Path(os.environ.get("ZCODE_DEPS_CACHE") or (Path.home() / ".zcode-android" / "deps-cache")).expanduser()
    / "ocr-py313"
)
WHEEL_CACHE = CACHE / "wheels"
MODEL_CACHE = CACHE / "models"
LICENSE_CACHE = CACHE / "licenses"
OUT = ROOT / "engine" / "cli" / "ocr-packages.mjs"
SUPPORT = ROOT / "engine" / "cli" / "ocr-support"
STATIC_SUPPORT = ("bin/ocr_main.py",)

OCR_VERSION = "5.0.0a18"
OCR_MODEL_VERSION = "v3.10.0"
PAYLOAD_VERSION = "ocr-5.0.0a18-v3.10.0-1"
DEPS_SUBDIR = "ocr-site"
SITE_PACKAGES = "site-packages"
PAYLOAD_DIR = "payload"
WHEELS_DIR = PAYLOAD_DIR + "/wheels"
MODELS_DIR = PAYLOAD_DIR + "/models"
MODEL_SUBDIR = SITE_PACKAGES + "/rapidocr/models/ppocrv6_small"
PAYLOAD_JSON_NAME = "payload.json"

EXTRACT_LIMITS = {
    "max_entries": 20000,
    "max_total_bytes": 256 * 1024 * 1024,
    "max_entry_bytes": 128 * 1024 * 1024,
}
LITE_MODEL_PREFIXES = ["rapidocr/models/lite/"]

PYPI_BASES = (
    ("tuna", "https://pypi.tuna.tsinghua.edu.cn"),
    ("aliyun", "https://mirrors.aliyun.com/pypi"),
    ("tencent", "https://mirrors.cloud.tencent.com/pypi"),
    ("huawei", "https://repo.huaweicloud.com/repository/pypi"),
    ("pypi", "https://files.pythonhosted.org"),
)

# 顺序固定；每个字段都是 PyPI 文件的实际值（2026-12-20 从 files.pythonhosted.org 下载后现算）。
WHEELS = (
    {
        "package": "rapidocrlite",
        "version": "5.0.0a18",
        "file": "rapidocrlite-5.0.0a18-cp313-cp313-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
        "bytes": 18115242,
        "sha256": "df3c6f64d0a86e3ad52080416dc6bb9c7f15029dcc67a55ba6d85dc9bbe97495",
        "path": "/packages/1a/44/f8eebac3d11e3f85541cad16cbfc42076267c6bbf6475d9ddc052020ac27/rapidocrlite-5.0.0a18-cp313-cp313-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
        "exclude_prefixes": LITE_MODEL_PREFIXES,
    },
    {
        "package": "onnxruntime",
        "version": "1.32.0",
        "file": "onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_aarch64.whl",
        "bytes": 23195811,
        "sha256": "54d02baff2df38777b4c3cc7af326406fe8b8a48f54720f4c446d2d327920a79",
        "path": "/packages/96/c7/26be6be3ebe42597a521645a7bb18701ce0716af87af0cd2c9281d2e84a5/onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_aarch64.whl",
        "exclude_prefixes": [],
    },
    {
        "package": "numpy",
        "version": "2.5.5",
        "file": "numpy-2.5.5-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
        "bytes": 15278148,
        "sha256": "ae2b8285d0b4eed24739c3ca9ec0fa424a0247489c01e1d5fe2815a599e11d33",
        "path": "/packages/57/06/de83b859944409bb9058bc6110581a3d7fc1f54d6df1222744911d7f6b19/numpy-2.5.5-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
        "exclude_prefixes": [],
    },
    {
        "package": "pillow",
        "version": "13.0.0",
        "file": "pillow-13.0.0-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
        "bytes": 6515908,
        "sha256": "19b66ca0a4d25cc0200b381ce824c7ea090db61427315e73cfb05dbf1b35c369",
        "path": "/packages/fb/3c/cd0770e96d20bfd990db024bcbd43897ff3e88da1f4782cf90ea231b1d4f/pillow-13.0.0-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
        "exclude_prefixes": [],
    },
    {
        "package": "PyYAML",
        "version": "6.0.5",
        "file": "pyyaml-6.0.5-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
        "bytes": 805466,
        "sha256": "3979ce0c178aac8e75a6b4f03df9a6fe9d1f0a69b641b820c096ac0c19d96a36",
        "path": "/packages/d5/a1/945b4de33a198bd0321931e9ef9dc218ca67c384cc6033f11aad5ed4c9c1/pyyaml-6.0.5-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
        "exclude_prefixes": [],
    },
    {
        "package": "requests",
        "version": "2.34.2",
        "file": "requests-2.34.2-py3-none-any.whl",
        "bytes": 73075,
        "sha256": "2a0d60c172f83ac6ab31e4554906c0f3b3588d37b5cb939b1c061f4907e278e0",
        "path": "/packages/a0/f4/c67b0b3f1b9245e8d266f0f112c500d50e5b4e83cb6f3b71b6528104182a/requests-2.34.2-py3-none-any.whl",
        "exclude_prefixes": [],
    },
    {
        "package": "urllib3",
        "version": "2.8.1",
        "file": "urllib3-2.8.1-py3-none-any.whl",
        "bytes": 137362,
        "sha256": "12e17a1ecf5a4b92c85b50e43c624b039033bf0ffadb98f77cd8e53fa57b0435",
        "path": "/packages/2a/6c/4df62db7d535c9b55abf7dfc92f86f15234eb82f7f45ce9ffc2be9f70743/urllib3-2.8.1-py3-none-any.whl",
        "exclude_prefixes": [],
    },
    {
        "package": "charset-normalizer",
        "version": "3.5.3",
        "file": "charset_normalizer-3.5.3-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
        "bytes": 238899,
        "sha256": "fd0341b9dea133d187d7c5a2cd7e21ae6449a7b68ea8c2454f9cf77def11ec1b",
        "path": "/packages/c2/22/f1d08fb14f5a7cc6ea88cde946136bb58c3d83038385268e541f424544fa/charset_normalizer-3.5.3-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
        "exclude_prefixes": [],
    },
    {
        "package": "idna",
        "version": "3.22",
        "file": "idna-3.22-py3-none-any.whl",
        "bytes": 70668,
        "sha256": "31a31af1332d71003834bba75d6ace36b5c68932a27e803d745d3fb0e78988e4",
        "path": "/packages/30/a7/caf58945e4b58d65a2e1600a58874c054186ed409c4ea39de423a0862dcb/idna-3.22-py3-none-any.whl",
        "exclude_prefixes": [],
    },
    {
        "package": "certifi",
        "version": "2026.11.20",
        "file": "certifi-2026.11.20-py3-none-any.whl",
        "bytes": 127913,
        "sha256": "7422df25243767b9877031a2248cb14d09ddac9beee846f4cef3d5c9191d488f",
        "path": "/packages/6d/39/5eec3296860b94ac20bb8ed807725b88f6adfab3f343df592afd975f5f86/certifi-2026.11.20-py3-none-any.whl",
        "exclude_prefixes": [],
    },
    {
        "package": "tqdm",
        "version": "4.70.2",
        "file": "tqdm-4.70.2-py3-none-any.whl",
        "bytes": 80326,
        "sha256": "5420da0446299e28e4ffacbf567e78f76c304202c830ce2d8333284137ec592e",
        "path": "/packages/62/3b/1be88874b4a3ba59026e1eb28bf3a1e9b56641162e86cbfd38baeb3282d9/tqdm-4.70.2-py3-none-any.whl",
        "exclude_prefixes": [],
    },
    {
        "package": "flatbuffers",
        "version": "26.12.11",
        "file": "flatbuffers-26.12.11-py3-none-any.whl",
        "bytes": 30962,
        "sha256": "d66fbef33012bcb895eed8254f91ced8c3d5ef4ed6019ae3fe96195edd53e6b3",
        "path": "/packages/e6/7f/bcc7654037a71c703a330be75a85a76b0b548c8d0edbfe092a662d268724/flatbuffers-26.12.11-py3-none-any.whl",
        "exclude_prefixes": [],
    },
    {
        "package": "packaging",
        "version": "26.4",
        "file": "packaging-26.4-py3-none-any.whl",
        "bytes": 140049,
        "sha256": "81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2",
        "path": "/packages/ba/7b/5504f91c9c2733f693d7759e50ede5d27119d4da7e5836c46d3b5ff81d56/packaging-26.4-py3-none-any.whl",
        "exclude_prefixes": [],
    },
    {
        "package": "protobuf",
        "version": "7.37.1",
        "file": "protobuf-7.37.1-cp310-abi3-manylinux2014_aarch64.whl",
        "bytes": 359446,
        "sha256": "c494ba8431716cae99d878cf5c7bacb778e4037b0da3c9b060e93e799705801b",
        "path": "/packages/0b/b6/abbc80fa6221c7fd927a65eb7b2e1b2796532f0f275f9af2a43f9dcef36c/protobuf-7.37.1-cp310-abi3-manylinux2014_aarch64.whl",
        "exclude_prefixes": [],
    },
)

MODELSCOPE_REPOS = "https://{host}/models/RapidAI/RapidOCR/resolve/{version}/{path}"
MODELS = (
    {
        "name": "PP-OCRv6_det_small.onnx",
        "bytes": 9929594,
        "sha256": "090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f",
        "path": "onnx/PP-OCRv6/det/PP-OCRv6_det_small.onnx",
        "versions": ("v3.10.0", "v3.9.2"),
    },
    {
        "name": "PP-OCRv6_rec_small.onnx",
        "bytes": 21234383,
        "sha256": "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884",
        "path": "onnx/PP-OCRv6/rec/PP-OCRv6_rec_small.onnx",
        "versions": ("v3.10.0", "v3.9.2"),
    },
    {
        "name": "ppocrv6_dict.txt",
        "bytes": 74947,
        "sha256": "b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d",
        "path": "paddle/PP-OCRv6/rec/PP-OCRv6_rec_small/ppocrv6_dict.txt",
        "versions": ("v3.10.0", "v3.9.2"),
    },
    {
        "name": "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
        "bytes": 585532,
        "sha256": "e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c",
        "path": "onnx/PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_mobile.onnx",
        "versions": ("v3.10.0", "v3.9.2"),
    },
)

# 完整性清单里做 sha256 抽样的关键文件（其余文件只核路径和尺寸；模型本身每次运行核 sha256）。
# 目的：不每次全量哈希 175 MB；manifest 全量路径+尺寸发现缺失/被换大小，抽样 + 模型哈希发现关键文件被改。
SAMPLE_PATHS = (
    "rapidocr/__init__.py",
    "rapidocr/main.py",
    "rapidocr/librapidocrlite.so",
    "rapidocr/default_models.yaml",
    "PIL/__init__.py",
    "numpy/__init__.py",
    "onnxruntime/__init__.py",
    "yaml/__init__.py",
    "requests/__init__.py",
    "tqdm/__init__.py",
    "google/protobuf/__init__.py",
)

# 模型权重的许可全文（PaddleOCR 仓库根 LICENSE，Apache-2.0；和模型文件一起放 LICENSES/）。
PADDLEOCR_LICENSE = {
    "name": "PaddleOCR-LICENSE",
    "bytes": 11376,
    "sha256": "3840c5c0c61c294264d2dd77b8777be6ddd90121ef4e0e64abcd22edea581d6e",
    "urls": [
        "https://gh-proxy.org/https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/main/LICENSE",
        "https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/main/LICENSE",
    ],
}

# 每个 wheel 里的许可文件 → 附件 LICENSES/ 下的路径（生成器从 wheel 里原样取，字节数/哈希在生成时核）。
LICENSE_ENTRIES = {
    "rapidocrlite": [
        ("rapidocrlite-5.0.0a18.dist-info/licenses/LICENSE", "LICENSES/rapidocrlite-LICENSE"),
        ("rapidocr/_indra_vendor/LICENSE", "LICENSES/rapidocrlite-indra-vendor-LICENSE"),
        ("rapidocr/models/lite/LICENSE", "LICENSES/rapidocrlite-bundled-lite-models-LICENSE"),
        ("rapidocr/models/lite/NOTICE", "LICENSES/rapidocrlite-bundled-lite-models-NOTICE"),
    ],
    "onnxruntime": [
        ("onnxruntime/LICENSE", "LICENSES/onnxruntime-LICENSE"),
        ("onnxruntime/ThirdPartyNotices.txt", "LICENSES/onnxruntime-ThirdPartyNotices.txt"),
    ],
    "numpy": [
        # 整棵 dist-info/licenses/ 都取（含 Liberty/Highway 等子组件许可）。
        ("__ALL_numpy-2.5.5.dist-info/licenses/__", "LICENSES/numpy/"),
    ],
    "pillow": [
        ("pillow-13.0.0.dist-info/licenses/LICENSE", "LICENSES/pillow-LICENSE"),
    ],
    "PyYAML": [
        ("pyyaml-6.0.5.dist-info/licenses/LICENSE", "LICENSES/pyyaml-LICENSE"),
    ],
    "requests": [
        ("requests-2.34.2.dist-info/licenses/LICENSE", "LICENSES/requests-LICENSE"),
        ("requests-2.34.2.dist-info/licenses/NOTICE", "LICENSES/requests-NOTICE"),
    ],
    "urllib3": [
        ("urllib3-2.8.1.dist-info/licenses/LICENSE.txt", "LICENSES/urllib3-LICENSE.txt"),
    ],
    "charset-normalizer": [
        ("charset_normalizer-3.5.3.dist-info/licenses/LICENSE", "LICENSES/charset-normalizer-LICENSE"),
    ],
    "idna": [
        ("idna-3.22.dist-info/licenses/LICENSE.md", "LICENSES/idna-LICENSE.md"),
    ],
    "certifi": [
        ("certifi-2026.11.20.dist-info/licenses/LICENSE", "LICENSES/certifi-LICENSE"),
    ],
    "tqdm": [
        ("tqdm-4.70.2.dist-info/licenses/LICENCE", "LICENSES/tqdm-LICENCE"),
    ],
    "flatbuffers": [
        ("flatbuffers-26.12.11.dist-info/licenses/LICENSE", "LICENSES/flatbuffers-LICENSE"),
    ],
    "packaging": [
        ("packaging-26.4.dist-info/licenses/LICENSE", "LICENSES/packaging-LICENSE"),
        ("packaging-26.4.dist-info/licenses/LICENSE.APACHE", "LICENSES/packaging-LICENSE.APACHE"),
        ("packaging-26.4.dist-info/licenses/LICENSE.BSD", "LICENSES/packaging-LICENSE.BSD"),
    ],
    "protobuf": [
        ("protobuf-7.37.1.dist-info/LICENSE", "LICENSES/protobuf-LICENSE"),
    ],
}

EXPECTED_TOP_LEVEL = (
    "rapidocr/__init__.py",
    "rapidocr/librapidocrlite.so",
    "onnxruntime/__init__.py",
    "numpy/__init__.py",
    "PIL/__init__.py",
    "yaml/__init__.py",
    "requests/__init__.py",
    "urllib3/__init__.py",
    "charset_normalizer/__init__.py",
    "idna/__init__.py",
    "certifi/__init__.py",
    "tqdm/__init__.py",
    "flatbuffers/__init__.py",
    "packaging/__init__.py",
    "google/protobuf/__init__.py",
)


class CheckError(Exception):
    pass


def digest(data):
    return hashlib.sha256(data).hexdigest()


def log_default(message):
    print(f"  {message}", file=sys.stderr)


def fetch(urls, log):
    last = None
    for url in urls:
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "zcode-android-build"})
            with urllib.request.urlopen(request, timeout=180) as response:
                data = response.read()
            log(f"  下了 {len(data)} 字节 ← {url}")
            return data
        except Exception as error:
            last = error
            log(f"  取不到 {url}：{error}")
    raise CheckError(f"所有来源都取不到：{urls[0]}（{last}）")


def load_cached(target, urls, expected_bytes, expected_sha256, log, network, label):
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.is_file():
        if not network:
            raise CheckError(f"缓存里没有{label}：{target}")
        data = fetch(urls, log)
        if len(data) != expected_bytes or digest(data) != expected_sha256:
            raise CheckError(
                f"下载的{label}和钉住的值对不上：{len(data)} 字节 / {digest(data)}，"
                f"应当是 {expected_bytes} / {expected_sha256}"
            )
        target.write_bytes(data)
    data = target.read_bytes()
    if len(data) != expected_bytes or digest(data) != expected_sha256:
        raise CheckError(
            f"缓存里的{label}和清单对不上：{target} {len(data)} 字节 / {digest(data)}，"
            f"应当是 {expected_bytes} / {expected_sha256}"
        )
    return data


def wheel_urls(spec):
    return [base + spec["path"] for _, base in PYPI_BASES]


def model_urls(spec):
    urls = []
    for version in spec["versions"]:
        for host in ("www.modelscope.cn", "modelscope.cn"):
            urls.append(MODELSCOPE_REPOS.format(host=host, version=version, path=spec["path"]))
    return urls


def all_packages():
    packages = []
    for spec in WHEELS:
        packages.append(
            {
                "file": spec["file"],
                "urls": wheel_urls(spec),
                "bytes": spec["bytes"],
                "sha256": spec["sha256"],
                "dest": f"{WHEELS_DIR}/{spec['file']}",
            }
        )
    for spec in MODELS:
        packages.append(
            {
                "file": spec["name"],
                "urls": model_urls(spec),
                "bytes": spec["bytes"],
                "sha256": spec["sha256"],
                "dest": f"{MODELS_DIR}/{spec['name']}",
            }
        )
    return packages


def validate_wheel_files(spec, data):
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except (OSError, zipfile.BadZipFile) as error:
        raise CheckError(f"{spec['file']} 打不开：{error}")
    with archive:
        names = set(archive.namelist())
        for entry, target in LICENSE_ENTRIES.get(spec["package"], []):
            if entry.startswith("__ALL_"):
                prefix = entry[len("__ALL_"):]
                prefix = prefix[: -len("__")]
                matches = sorted(name for name in names if name.startswith(prefix) and not name.endswith("/"))
                if not matches:
                    raise CheckError(f"{spec['file']} 里没有许可目录 {prefix}")
                continue
            if entry not in names:
                raise CheckError(f"{spec['file']} 里没有许可文件 {entry}（位置变了？）")
        for top in EXPECTED_TOP_LEVEL:
            if top.startswith("rapidocr/") and spec["package"] == "rapidocrlite":
                if top not in names:
                    raise CheckError(f"{spec['file']} 里没有 {top}")
        return names


def extracted_stats(spec, data, sample_paths=()):
    """返回 (entries, samples)：entries 是 (path, bytes) 列表，samples 是 {path: sha256}。"""
    archive = zipfile.ZipFile(io.BytesIO(data))
    entries = []
    samples = {}
    wanted = set(sample_paths)
    with archive:
        for info in archive.infolist():
            if info.is_dir():
                continue
            name = info.filename
            if any(name.startswith(prefix) for prefix in spec["exclude_prefixes"]):
                continue
            if name.startswith("/") or "\\" in name or ".." in name.split("/"):
                raise CheckError(f"{spec['file']} 里有不干净的条目：{name!r}")
            mode = (info.external_attr >> 16) & 0xFFFF
            if stat.S_IFMT(mode) == stat.S_IFLNK:
                raise CheckError(f"{spec['file']} 里有软链：{name}")
            entries.append((name, info.file_size))
            if name in wanted:
                samples[name] = digest(archive.read(name))
    return entries, samples


def support_licenses_for_wheel(spec, data):
    """返回 {附件相对路径: bytes}。"""
    out = {}
    archive = zipfile.ZipFile(io.BytesIO(data))
    with archive:
        names = archive.namelist()
        for entry, target in LICENSE_ENTRIES.get(spec["package"], []):
            if entry.startswith("__ALL_"):
                prefix = entry[len("__ALL_"):]
                prefix = prefix[: -len("__")]
                base_target = target.rstrip("/") + "/"
                matches = sorted(name for name in names if name.startswith(prefix) and not name.endswith("/"))
                if not matches:
                    raise CheckError(f"{spec['file']} 里没有许可目录 {prefix}")
                for name in matches:
                    relative = name[len(prefix):]
                    if not relative or ".." in relative.split("/"):
                        raise CheckError(f"许可路径不对：{name}")
                    out[base_target + relative] = archive.read(name)
                continue
            out[target] = archive.read(entry)
    return out


def build_payload_json(packages, packages_sha256, integrity_sha256, extracted_files, extracted_bytes):
    wheels = []
    for spec in WHEELS:
        wheels.append(
            {
                "package": spec["package"],
                "version": spec["version"],
                "file": spec["file"],
                "bytes": spec["bytes"],
                "sha256": spec["sha256"],
                "exclude_prefixes": list(spec["exclude_prefixes"]),
            }
        )
    models = []
    for spec in MODELS:
        models.append(
            {
                "name": spec["name"],
                "bytes": spec["bytes"],
                "sha256": spec["sha256"],
                "dest": f"rapidocr/models/ppocrv6_small/{spec['name']}",
            }
        )
    payload = {
        "schema": 1,
        "payload_version": PAYLOAD_VERSION,
        "packages_sha256": packages_sha256,
        "deps_subdir": DEPS_SUBDIR,
        "site_packages": SITE_PACKAGES,
        "payload_dir": PAYLOAD_DIR,
        "wheels": wheels,
        "models": models,
        "limits": EXTRACT_LIMITS,
        "expected_top_level": list(EXPECTED_TOP_LEVEL),
        "integrity": {
            "file": "integrity.json",
            "sha256": integrity_sha256,
            "files": extracted_files,
            "bytes": extracted_bytes,
        },
    }
    return payload


def render(log, network):
    cache_data = {}
    wheel_stats = []
    support = {}
    manifest_by_path = {}
    samples = {}
    for spec in WHEELS:
        data = load_cached(
            WHEEL_CACHE / spec["file"], wheel_urls(spec), spec["bytes"], spec["sha256"], log, network, f"wheel {spec['file']}"
        )
        cache_data[spec["file"]] = data
        validate_wheel_files(spec, data)
        entries, wheel_samples = extracted_stats(spec, data, SAMPLE_PATHS)
        for name, size in entries:
            if name in manifest_by_path:
                raise CheckError(f"多个 wheel 解压出同一个路径：{name}")
            manifest_by_path[name] = size
        for name, value in wheel_samples.items():
            if name in samples:
                raise CheckError(f"抽样文件出现在多个 wheel：{name}")
            samples[name] = value
        wheel_stats.append((spec, len(entries), sum(size for _name, size in entries), [name for name, _size in entries]))
        support.update(support_licenses_for_wheel(spec, data))
    for spec in MODELS:
        load_cached(MODEL_CACHE / spec["name"], model_urls(spec), spec["bytes"], spec["sha256"], log, network, f"模型 {spec['name']}")
        dest = f"rapidocr/models/ppocrv6_small/{spec['name']}"
        if dest in manifest_by_path:
            raise CheckError(f"模型落点和 wheel 文件重名：{dest}")
        manifest_by_path[dest] = spec["bytes"]
    for name in SAMPLE_PATHS:
        if name not in samples:
            raise CheckError(f"完整性抽样文件不在载荷里：{name}")
    license_data = load_cached(
        LICENSE_CACHE / PADDLEOCR_LICENSE["name"],
        PADDLEOCR_LICENSE["urls"],
        PADDLEOCR_LICENSE["bytes"],
        PADDLEOCR_LICENSE["sha256"],
        log,
        network,
        "PaddleOCR 许可",
    )
    support[f"LICENSES/{PADDLEOCR_LICENSE['name']}"] = license_data
    support["LICENSES/PP-OCRv6-models-NOTICE.txt"] = (
        "PP-OCRv6 small 的 det / rec 模型权重（PP-OCRv6_det_small.onnx / PP-OCRv6_rec_small.onnx）\n"
        "和字典（ppocrv6_dict.txt），以及 PP-OCRv4 mobile 的方向分类模型\n"
        "（ch_ppocr_mobile_v2.0_cls_mobile.onnx，不是 PP-OCRv6）来自 RapidAI/RapidOCR 的 ModelScope 仓库：\n"
        "  https://www.modelscope.cn/models/RapidAI/RapidOCR\n"
        "  v3.10.0 / v3.9.2 版本钉死；模型许可为 Apache-2.0（PaddleOCR / RapidOCR\n"
        "  MODEL_LICENSES.md 声明注册模型全部 Apache-2.0），全文见 LICENSES/PaddleOCR-LICENSE。\n"
        "模型文件按原始字节随载荷分发，字节数和 sha256 钉在 engine/cli/ocr-packages.mjs 里，运行时显式指定本地路径，\n"
        "不访问 ModelScope / 任何网络地址。\n"
    ).encode("utf-8")

    all_wheel_names = set(manifest_by_path)
    for top in EXPECTED_TOP_LEVEL:
        if top not in all_wheel_names:
            raise CheckError(f"载荷里缺顶层文件 {top}（wheel 内容变了？）")

    manifest_files = [
        {"path": name, "bytes": manifest_by_path[name]} for name in sorted(manifest_by_path)
    ]
    sample_list = [{"path": name, "sha256": samples[name]} for name in sorted(samples)]
    extracted_files = len(manifest_files)
    extracted_bytes = sum(item["bytes"] for item in manifest_files)
    if extracted_files != sum(item[1] for item in wheel_stats) + len(MODELS):
        raise CheckError("完整性清单文件数和 wheel/模型统计不一致")
    integrity = {
        "schema": 1,
        "manifest_version": PAYLOAD_VERSION,
        "file_count": extracted_files,
        "total_bytes": extracted_bytes,
        "files": manifest_files,
        "samples": sample_list,
    }
    integrity_bytes = (json.dumps(integrity, ensure_ascii=False, indent=2, sort_keys=False) + "\n").encode("utf-8")
    integrity_sha256 = digest(integrity_bytes)
    support["integrity.json"] = integrity_bytes

    packages = all_packages()
    download = sum(pkg["bytes"] for pkg in packages)
    payload_bytes = download
    fingerprint = digest("".join(f"{pkg['file']} {pkg['sha256']}\n" for pkg in packages).encode("utf-8"))
    model_bytes = sum(spec["bytes"] for spec in MODELS)

    payload = build_payload_json(packages, fingerprint, integrity_sha256, extracted_files, extracted_bytes)
    support[PAYLOAD_JSON_NAME] = (
        json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=False) + "\n"
    ).encode("utf-8")

    # 静态入口脚本：必须存在、能用 Python 3.9+ 编译。
    script_path = SUPPORT / "bin" / "ocr_main.py"
    if not script_path.is_file():
        raise CheckError(f"缺少静态入口脚本 {script_path}")
    script_bytes = script_path.read_bytes()
    try:
        compile(script_bytes, str(script_path), "exec")
    except SyntaxError as error:
        raise CheckError(f"{script_path} 语法不对：{error}")
    support["bin/ocr_main.py"] = script_bytes

    sources = [
        "外置 OCR（engine/cli/ocr-support/SOURCES.txt）——由 tools/build-ocr-packages.py 生成。",
        "",
        "形态：借外置 Python 3.13（runtime: python / requires: python）；模型走 PP-OCRv6 small（Apache-2.0），",
        "不用 lite / OpenRAIL，不用 OpenCV；运行时禁止联网下载，模型与依赖全部随载荷带齐。",
        "",
        "载荷布局（安装器 files 格式落到工具目录 files/cli/ocr/，只读）：",
        f"  {WHEELS_DIR}/<wheel>        {len(WHEELS)} 个 wheel（原字节；下载 bytes/sha256 与清单一致）",
        f"  {MODELS_DIR}/<模型>         {len(MODELS)} 个模型文件",
        f"  bin/ocr_main.py             入口脚本（纯标准库引导；首次运行把 wheel 解压到 $ZCODE_CLI_DEPS/{SITE_PACKAGES}）",
        f"  {PAYLOAD_JSON_NAME}         载荷清单（版本 / 文件 / bytes / sha256 / 解压排除与上限 / 完整性引用）",
        "  integrity.json              完整性清单（解压后的全部文件路径 + 尺寸；关键文件抽样 sha256）",
        "  PAYLOAD.md                  载荷与解压说明",
        "  LICENSES/                   各 wheel 的许可 / NOTICE 全文 + PaddleOCR 模型许可",
        "",
        "实际体积（生成器从缓存文件现算，不是估算）：",
        f"  下载字节（也是载荷字节） = {download}",
        f"  工具目录 payload 字节    = {payload_bytes}",
        f"  解压到项目依赖的字节     = {extracted_bytes}（{extracted_files} 个文件）",
        f"  其中模型字节             = {model_bytes}（{len(MODELS)} 个文件）",
        f"  整组包指纹（按清单顺序 file + 空格 + sha256 + 换行 再 sha256）= {fingerprint}",
        "",
        "Python wheels（PyPI，cp313 / aarch64 或 py3-none-any）：",
    ]
    for spec in WHEELS:
        sources.extend(
            [
                f"  - {spec['package']} {spec['version']}",
                f"    file   {spec['file']}",
                f"    bytes  {spec['bytes']}",
                f"    sha256 {spec['sha256']}",
                f"    license {', '.join(sorted(target for entry, target in LICENSE_ENTRIES.get(spec['package'], []) if not entry.startswith('__ALL_'))) or 'LICENSES/numpy/'}",
                "    urls:",
            ]
        )
        for url in wheel_urls(spec):
            sources.append(f"      {url}")
    sources.extend(["", "PP-OCRv6 small det/rec 与字典 + PP-OCRv4 mobile 方向分类模型（RapidAI/RapidOCR ModelScope，Apache-2.0）："])
    for spec in MODELS:
        sources.extend(
            [
                f"  - {spec['name']}",
                f"    bytes  {spec['bytes']}",
                f"    sha256 {spec['sha256']}",
                "    urls:",
            ]
        )
        for url in model_urls(spec):
            sources.append(f"      {url}")
    sources.extend(
        [
            "",
            "说明：",
            "  1. rapidocrlite 5.0.0a18 的 wheel 里自带 rapidocr/models/lite/（Indra OCR 权重，OpenRAIL-M / AI PUBS OPEN RAIL-M，",
            "     不是 Apache-2.0）。本工具走 PP-OCRv6 small 路线，ocr_main.py 解压时明确排除 rapidocr/models/lite/，",
            "     不落到项目依赖目录、不加载；为保持上游 wheel 原字节和许可合规，wheel 里的 lite 许可/NOTICE 仍随",
            "     LICENSES/rapidocrlite-bundled-lite-models-* 一并保留，SOURCES 也如实记下。",
            "  2. onnxruntime 1.32.0 按要求与它的声明依赖（flatbuffers / packaging / protobuf）一起带齐；",
            "     但 rapidocrlite 5.0.0a18 的原生引擎（librapidocrlite.so）自带 ONNX 解析/推理，其 Python 代码的",
            "     PP-OCRv6 / lite 路径没有 import onnxruntime（只有 PPOCR_INDRA_BACKEND=ort 的测试参考路径才需要）。",
            "     保留 onnxruntime 不影响离线运行；如果主线后续确认不需要，可另立版本去掉（体积可再降）。",
            "  3. 模型文件由 ocr_main.py 显式传 Det.model_path / Rec.model_path / Rec.rec_keys_path / Cls.model_path，",
            "     Global.model_root_dir 指向本地模型目录；脚本不调用 download_models，不访问 modelscope。",
            f"  4. 解压安全：只解到 $ZCODE_CLI_DEPS/{SITE_PACKAGES} 的临时目录，校验路径（无 .. / 绝对路径 / 软链）、",
            f"     条目数 ≤ {EXTRACT_LIMITS['max_entries']}、总字节 ≤ {EXTRACT_LIMITS['max_total_bytes']}、单条 ≤ {EXTRACT_LIMITS['max_entry_bytes']}，",
            "     成功后原子切换并写 .ocr-ready.json 版本标记；失败清理临时目录并恢复旧目录（恢复失败时保留 .old-* 备份）。",
            "  5. 完整性：integrity.json 列出解压后的全部 1717 个文件路径 + 尺寸（含模型），并给关键文件抽样 sha256；",
            "     每次运行快速核对全部路径/尺寸 + 抽样 sha + 4 个模型完整 sha256，不做 175 MB 全量哈希；",
            "     缺文件、尺寸不符或 import/引擎创建失败时自动做一次受控重解再报。",
            "",
            "许可全文都在 LICENSES/ 下：wheel 自带许可从各自 wheel 原样取出；PaddleOCR-LICENSE 取自",
            "https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/main/LICENSE（gh-proxy 镜像同哈希）。",
            "各包的完整许可清单（含 numpy 子组件、onnxruntime ThirdPartyNotices）见 LICENSES/ 目录。",
            "",
        ]
    )
    support["SOURCES.txt"] = ("\n".join(sources) + "\n").encode("utf-8")

    payload_md = [
        "# OCR 载荷说明（engine/cli/ocr-support/PAYLOAD.md）",
        "",
        "本文件由 `tools/build-ocr-packages.py` 生成，随 `ocr-support` 安装到工具目录 `files/cli/ocr/`。",
        "",
        f"- 载荷版本：`{PAYLOAD_VERSION}`",
        f"- 依赖子目录（清单 `depsSubdir`）：`{DEPS_SUBDIR}`",
        f"- 首次解压目标：`$ZCODE_CLI_DEPS/{SITE_PACKAGES}`（即 `~/.zcode/projects/<工作区哈希前16位>/{DEPS_SUBDIR}/{SITE_PACKAGES}`）",
        f"- 模型落点：`{MODEL_SUBDIR}/`",
        f"- 下载 / 载荷：{download} 字节（{len(WHEELS)} 个 wheel + {len(MODELS)} 个模型）",
        f"- 项目依赖解压：{extracted_bytes} 字节 / {extracted_files} 个文件（不含工具目录里的载荷与许可）",
        "",
        "## 目录",
        "",
        "```",
        "files/cli/ocr/",
        "  bin/ocr_main.py             入口脚本（纯标准库引导）",
        "  payload.json                载荷清单（版本 / 文件 / bytes / sha256 / 排除前缀 / 上限 / 完整性引用）",
        "  integrity.json              完整性清单（解压后全部文件路径+尺寸；关键文件抽样 sha256）",
        "  payload/wheels/*.whl        只读安装载荷（原字节）",
        "  payload/models/*.onnx/*.txt 只读模型载荷",
        "  PAYLOAD.md                  本文件",
        "  SOURCES.txt                 来源与许可说明",
        "  LICENSES/                   许可全文",
        "```",
        "",
        "## 首次运行与换项目",
        "",
        f"1. 启动器把项目依赖目录设成 `ZCODE_CLI_DEPS`（`.../{DEPS_SUBDIR}`），窄权限把它放进可写范围。",
        f"2. `ocr_main.py` 检查 `$ZCODE_CLI_DEPS/.ocr-ready.json`、`{SITE_PACKAGES}`、完整性清单（全部文件路径+尺寸、关键文件抽样 sha256）和 4 个模型 sha256；都匹配就跳过解压。",
        "3. 否则在 `$ZCODE_CLI_DEPS` 下建临时目录，逐个校验 `payload/wheels/*.whl` 的 bytes/sha256 后用标准库",
        "   `zipfile` 安全解压（拒绝绝对路径、`..`、软链、非普通文件、超条目数/超字节），再把 `payload/models/*`",
        "   复制到 `rapidocr/models/ppocrv6_small/`，校验每个模型 sha256。",
        "4. 全部通过后把旧 `site-packages` 改名为备份、临时目录 rename 成 `site-packages`（原子切换）、写版本标记，最后删备份；",
        "   任一步失败清理临时目录并恢复旧目录；恢复也失败时保留 `.old-*` 备份，不删。",
        "5. 换项目或用「设置 → 项目管理 → 项目依赖」清理后，只影响当前项目；下一次运行离线重新解压（不联网），不删除旧项目数据。",
        "6. 启动时会清理本工具命名规则的陈旧 `.site-packages.tmp-*` / `.site-packages.old-*` / `.ocr-ready.json.tmp-*`，不碰其他名字。",
        "7. 完整性校验的取舍：每次不哈希 175 MB，只做全量路径/尺寸（stat）+ 关键文件抽样 sha256 + 模型完整 sha256；",
        "   发现缺失/尺寸不符，或 import/引擎创建失败时，自动做一次受控重解再重试，仍失败才报错。",
        "",
        "## 排除与限制",
        "",
        "- `rapidocrlite` wheel 里的 `rapidocr/models/lite/`（OpenRAIL-M 权重）不会解压，也不会加载。",
        "- 模型必须全部是本地文件；det/rec/字典是 PP-OCRv6 small，方向分类是 PP-OCRv4 mobile（不是同一个模型代际）；脚本显式传 4 个模型路径，禁止运行时访问 modelscope / 网络下载。",
        "- 输入图片必须在当前工作区（`ZCODE_PROJECT_DIR`）内；默认最长边限制 1600；PDF 请先转成图片。",
        f"- 解压上限：条目数 ≤ {EXTRACT_LIMITS['max_entries']}、总字节 ≤ {EXTRACT_LIMITS['max_total_bytes']}、"
        f"单条 ≤ {EXTRACT_LIMITS['max_entry_bytes']}。",
        "",
    ]
    support["PAYLOAD.md"] = ("\n".join(payload_md) + "\n").encode("utf-8")

    support_bytes = sum(len(content) for content in support.values())
    support_files = len(support)
    installed = payload_bytes + support_bytes
    installed_files = len(packages) + support_files

    header = [
        "// 外置 OCR 的包清单（engine/cli/ocr-packages.mjs）。",
        "//",
        "// 由 tools/build-ocr-packages.py 生成，不要手改：换版本、换文件、换模型都在那个脚本里改，然后重新生成：",
        "//   python3 -I tools/build-ocr-packages.py            生成（缓存里没有的文件从公开源下载到专用目录）",
        "//   python3 -I tools/build-ocr-packages.py --check    只核对、不联网",
        "//",
        "// 路线：PP-OCRv6 small（Apache-2.0），不用 lite / OpenRAIL，不用 OpenCV；模型随载荷带齐，运行时禁止联网下载。",
        "// 装的是什么（PyPI / ModelScope 公开产物；版本、字节数、sha256 逐个钉死）：",
        "//   · rapidocrlite 5.0.0a18（原生 librapidocrlite.so，自带 ONNX 解析/推理；提供 rapidocr 模块）",
        "//   · onnxruntime 1.32.0 + flatbuffers 26.12.11 / packaging 26.4 / protobuf 7.37.1",
        "//   · numpy 2.5.5、Pillow 13.0.0、PyYAML 6.0.5、requests 2.34.2（urllib3 2.8.1、charset-normalizer 3.5.3、",
        "//     idna 3.22、certifi 2026.11.20）、tqdm 4.70.2",
        "//   · PP-OCRv6 small det / rec / 字典（Apache-2.0）：PP-OCRv6_det_small.onnx / PP-OCRv6_rec_small.onnx / ppocrv6_dict.txt",
        "//   · 方向分类是 PP-OCRv4 mobile（Apache-2.0，不是 PP-OCRv6）：ch_ppocr_mobile_v2.0_cls_mobile.onnx",
        "//",
        "// 形态：借外置 Python 3.13（runtime/requires: python）；安装器 files 格式把每个文件校验后落到工具目录",
        "// payload/wheels/ 与 payload/models/（只读）。首次在项目运行时，bin/ocr_main.py 用标准库把 wheel 安全解压到",
        "// $ZCODE_CLI_DEPS/site-packages（清单 depsSubdir: \"ocr-site\"），模型放到 site-packages/rapidocr/models/",
        "// ppocrv6_small/；换项目/清理后离线重新解压，不删旧项目数据。rapidocrlite wheel 自带的 models/lite/（OpenRAIL-M）",
        "// 解压时明确排除；运行时显式本地模型路径，禁止 modelscope / 联网下载。完整性清单 integrity.json 列出解压后",
        "// 全部文件路径+尺寸并抽样关键文件 sha256；运行时核对清单/模型，缺文件或 import/引擎失败自动重解一次。",
        "//",
        "// 数字怎么来的（生成器从缓存文件现算，不是估算）：",
        f"//   包数 {len(packages)} = {len(WHEELS)} 个 wheel + {len(MODELS)} 个模型文件。",
        f"//   OCR_DOWNLOAD_BYTES = {download}    清单里每个文件 bytes 之和。",
        f"//   OCR_PAYLOAD_BYTES = {payload_bytes}    落到工具目录 payload/ 的字节数（与下载字节相同）。",
        f"//   OCR_SUPPORT_BYTES = {support_bytes}    附件目录（{support_files} 个文件）的字节数。",
        f"//   OCR_INSTALLED_BYTES = {installed}    = payload + support（工具目录 files/cli/ocr/ 的总字节）。",
        f"//   OCR_INSTALLED_FILES = {installed_files}    = {len(packages)} 个载荷文件 + {support_files} 个附件文件。",
        f"//   OCR_EXTRACTED_BYTES = {extracted_bytes}    首次解压到项目依赖 site-packages 的字节（{extracted_files} 个文件；不含 lite/）。",
        f"//   OCR_EXTRACTED_FILES = {extracted_files}",
        f"//   OCR_PROJECT_DEPS_BYTES = {extracted_bytes}（= OCR_EXTRACTED_BYTES）",
        f"//   OCR_PROJECT_DEPS_FILES = {extracted_files}",
        f"//   OCR_MODEL_BYTES = {model_bytes}    4 个模型合计。",
        f"//   OCR_PACKAGES_SHA256 = {fingerprint}",
        "//     整组包指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256（和 SSH / SQLLine 同一算法）。",
        "",
        f'export const OCR_VERSION = "{OCR_VERSION}";',
        f'export const OCR_MODEL_VERSION = "{OCR_MODEL_VERSION}";',
        f'export const OCR_PAYLOAD_VERSION = "{PAYLOAD_VERSION}";',
        f'export const OCR_DEPS_SUBDIR = "{DEPS_SUBDIR}";',
        f'export const OCR_SITE_PACKAGES = "{SITE_PACKAGES}";',
        f'export const OCR_PAYLOAD_DIR = "{PAYLOAD_DIR}";',
        "export const OCR_PACKAGE_VERSIONS = Object.freeze({",
    ]
    for spec in WHEELS:
        header.append(f'  {json.dumps(spec["package"])}: {json.dumps(spec["version"])},')
    header.extend(
        [
            "});",
            f"export const OCR_PACKAGES_SHA256 = {json.dumps(fingerprint)};",
            f"export const OCR_DOWNLOAD_BYTES = {download};",
            f"export const OCR_PAYLOAD_BYTES = {payload_bytes};",
            f"export const OCR_SUPPORT_BYTES = {support_bytes};",
            f"export const OCR_INSTALLED_BYTES = {installed};",
            f"export const OCR_INSTALLED_FILES = {installed_files};",
            f"export const OCR_EXTRACTED_BYTES = {extracted_bytes};",
            f"export const OCR_EXTRACTED_FILES = {extracted_files};",
            f"export const OCR_PROJECT_DEPS_BYTES = {extracted_bytes};",
            f"export const OCR_PROJECT_DEPS_FILES = {extracted_files};",
            f"export const OCR_MODEL_BYTES = {model_bytes};",
            f'export const OCR_PAYLOAD_JSON = "{PAYLOAD_JSON_NAME}";',
            f'export const OCR_INTEGRITY_FILE = "integrity.json";',
            f'export const OCR_INTEGRITY_SHA256 = "{integrity_sha256}";',
            "export const OCR_MODEL_FILES = Object.freeze([",
        ]
    )
    for spec in MODELS:
        header.append("  {")
        header.append(f'    name: {json.dumps(spec["name"])},')
        header.append(f'    bytes: {spec["bytes"]},')
        header.append(f'    sha256: {json.dumps(spec["sha256"])},')
        header.append(f'    dest: {json.dumps("rapidocr/models/ppocrv6_small/" + spec["name"])},')
        header.append("  },")
    header.extend(
        [
            "]);",
            "export const OCR_PACKAGES = Object.freeze([",
        ]
    )
    for pkg in packages:
        header.append("  {")
        header.append(f"    file: {json.dumps(pkg['file'])},")
        header.append("    urls: [")
        for url in pkg["urls"]:
            header.append(f"      {json.dumps(url)},")
        header.append("    ],")
        header.append(f"    bytes: {pkg['bytes']},")
        header.append(f"    sha256: {json.dumps(pkg['sha256'])},")
        header.append(f"    dest: {json.dumps(pkg['dest'])},")
        header.append("  },")
    header += ["]);", ""]
    stats = {
        "packages": len(packages),
        "download": download,
        "payload_bytes": payload_bytes,
        "support_bytes": support_bytes,
        "support_files": support_files,
        "installed": installed,
        "installed_files": installed_files,
        "extracted_bytes": extracted_bytes,
        "extracted_files": extracted_files,
        "model_bytes": model_bytes,
    }
    return "\n".join(header), support, stats


def compare_support(support, problems):
    wanted = set(support)
    if SUPPORT.is_dir():
        for path in sorted(SUPPORT.rglob("*")):
            if path.is_dir():
                continue
            relative = path.relative_to(SUPPORT).as_posix()
            if relative not in wanted:
                problems.append(f"engine/cli/ocr-support/{relative} 不该在这里（生成器/静态文件清单里没有它）")
    for relative, content in sorted(support.items()):
        target = SUPPORT / relative
        if not target.is_file() or target.is_symlink():
            problems.append(f"engine/cli/ocr-support/{relative} 不在")
        elif target.read_bytes() != content:
            problems.append(f"engine/cli/ocr-support/{relative} 和生成器现在算出来的不一样")


def main():
    parser = argparse.ArgumentParser(description="外置 OCR 的包清单和附件（engine/cli/ocr-packages.mjs + engine/cli/ocr-support/）")
    parser.add_argument("--check", action="store_true", help="只核对、不联网：缓存里的文件、生成物、附件目录一致")
    args = parser.parse_args()
    log = (lambda message: None) if args.check else log_default
    try:
        text, support, stats = render(log, network=not args.check)
        if args.check:
            problems = []
            if not OUT.is_file():
                problems.append(f"{OUT} 不在")
            elif OUT.read_text(encoding="utf-8") != text:
                problems.append(f"{OUT} 和生成器现在算出来的不一样（改了清单没重新生成？）")
            compare_support(support, problems)
            if problems:
                for line in problems:
                    print(f"  - {line}", file=sys.stderr)
                raise CheckError("engine/cli/ocr-packages.mjs 或 engine/cli/ocr-support/ 和生成器对不上")
            print(
                "ok：缓存里的 {} 个文件和清单一致；ocr-packages.mjs 和附件目录（{} 个文件）一字不差，"
                "下载/载荷 {} 字节、工具目录装好 {} 字节、项目依赖解压 {} 字节 / {} 个文件（模型 {} 字节）".format(
                    stats["packages"],
                    stats["support_files"],
                    stats["download"],
                    stats["installed"],
                    stats["extracted_bytes"],
                    stats["extracted_files"],
                    stats["model_bytes"],
                )
            )
            return
        OUT.write_text(text, encoding="utf-8")
        for relative, content in support.items():
            target = SUPPORT / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.is_file() or target.read_bytes() != content:
                target.write_bytes(content)
                log(f"写了 engine/cli/ocr-support/{relative}")
        for path in sorted(SUPPORT.rglob("*"), reverse=True):
            if path.is_file() and path.relative_to(SUPPORT).as_posix() not in support:
                path.unlink()
                log(f"删了 engine/cli/ocr-support/{path.relative_to(SUPPORT).as_posix()}")
        for path in sorted(SUPPORT.rglob("*"), reverse=True):
            if path.is_dir() and not any(path.iterdir()):
                path.rmdir()
        print(
            "已生成 engine/cli/ocr-packages.mjs（{} 个文件，下载/载荷 {} 字节）和 "
            "engine/cli/ocr-support/（{} 个文件）；工具目录装好 {} 字节；项目依赖解压 {} 字节（{} 个文件，模型 {} 字节）".format(
                stats["packages"],
                stats["download"],
                stats["support_files"],
                stats["installed"],
                stats["extracted_bytes"],
                stats["extracted_files"],
                stats["model_bytes"],
            )
        )
    except CheckError as error:
        print(f"不对：{error}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
