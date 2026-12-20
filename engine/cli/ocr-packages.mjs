// 外置 OCR 的包清单（engine/cli/ocr-packages.mjs）。
//
// 由 tools/build-ocr-packages.py 生成，不要手改：换版本、换文件、换模型都在那个脚本里改，然后重新生成：
//   python3 -I tools/build-ocr-packages.py            生成（缓存里没有的文件从公开源下载到专用目录）
//   python3 -I tools/build-ocr-packages.py --check    只核对、不联网
//
// 路线：PP-OCRv6 small（Apache-2.0），不用 lite / OpenRAIL，不用 OpenCV；模型随载荷带齐，运行时禁止联网下载。
// 装的是什么（PyPI / ModelScope 公开产物；版本、字节数、sha256 逐个钉死）：
//   · rapidocrlite 5.0.0a18（原生 librapidocrlite.so，自带 ONNX 解析/推理；提供 rapidocr 模块）
//   · onnxruntime 1.32.0 + flatbuffers 26.12.11 / packaging 26.4 / protobuf 7.37.1
//   · numpy 2.5.5、Pillow 13.0.0、PyYAML 6.0.5、requests 2.34.2（urllib3 2.8.1、charset-normalizer 3.5.3、
//     idna 3.22、certifi 2026.11.20）、tqdm 4.70.2
//   · PP-OCRv6 small det / rec / 字典（Apache-2.0）：PP-OCRv6_det_small.onnx / PP-OCRv6_rec_small.onnx / ppocrv6_dict.txt
//   · 方向分类是 PP-OCRv4 mobile（Apache-2.0，不是 PP-OCRv6）：ch_ppocr_mobile_v2.0_cls_mobile.onnx
//
// 形态：借外置 Python 3.13（runtime/requires: python）；安装器 files 格式把每个文件校验后落到工具目录
// payload/wheels/ 与 payload/models/（只读）。首次在项目运行时，bin/ocr_main.py 用标准库把 wheel 安全解压到
// $ZCODE_CLI_DEPS/site-packages（清单 depsSubdir: "ocr-site"），模型放到 site-packages/rapidocr/models/
// ppocrv6_small/；换项目/清理后离线重新解压，不删旧项目数据。rapidocrlite wheel 自带的 models/lite/（OpenRAIL-M）
// 解压时明确排除；运行时显式本地模型路径，禁止 modelscope / 联网下载。完整性清单 integrity.json 列出解压后
// 全部文件路径+尺寸并抽样关键文件 sha256；运行时核对清单/模型，缺文件或 import/引擎失败自动重解一次。
//
// 数字怎么来的（生成器从缓存文件现算，不是估算）：
//   包数 18 = 14 个 wheel + 4 个模型文件。
//   OCR_DOWNLOAD_BYTES = 96993731    清单里每个文件 bytes 之和。
//   OCR_PAYLOAD_BYTES = 96993731    落到工具目录 payload/ 的字节数（与下载字节相同）。
//   OCR_SUPPORT_BYTES = 813501    附件目录（44 个文件）的字节数。
//   OCR_INSTALLED_BYTES = 97807232    = payload + support（工具目录 files/cli/ocr/ 的总字节）。
//   OCR_INSTALLED_FILES = 62    = 18 个载荷文件 + 44 个附件文件。
//   OCR_EXTRACTED_BYTES = 175173704    首次解压到项目依赖 site-packages 的字节（1717 个文件；不含 lite/）。
//   OCR_EXTRACTED_FILES = 1717
//   OCR_PROJECT_DEPS_BYTES = 175173704（= OCR_EXTRACTED_BYTES）
//   OCR_PROJECT_DEPS_FILES = 1717
//   OCR_MODEL_BYTES = 31824456    4 个模型合计。
//   OCR_PACKAGES_SHA256 = 56699378366185a7b48a2ea1c3e60df84b3bb8533e849aeaf535f4dc5819abae
//     整组包指纹：按清单顺序把每个包的「file + 空格 + sha256 + 换行」拼起来算 sha256（和 SSH / SQLLine 同一算法）。

export const OCR_VERSION = "5.0.0a18";
export const OCR_MODEL_VERSION = "v3.10.0";
export const OCR_PAYLOAD_VERSION = "ocr-5.0.0a18-v3.10.0-1";
export const OCR_DEPS_SUBDIR = "ocr-site";
export const OCR_SITE_PACKAGES = "site-packages";
export const OCR_PAYLOAD_DIR = "payload";
export const OCR_PACKAGE_VERSIONS = Object.freeze({
  "rapidocrlite": "5.0.0a18",
  "onnxruntime": "1.32.0",
  "numpy": "2.5.5",
  "pillow": "13.0.0",
  "PyYAML": "6.0.5",
  "requests": "2.34.2",
  "urllib3": "2.8.1",
  "charset-normalizer": "3.5.3",
  "idna": "3.22",
  "certifi": "2026.11.20",
  "tqdm": "4.70.2",
  "flatbuffers": "26.12.11",
  "packaging": "26.4",
  "protobuf": "7.37.1",
});
export const OCR_PACKAGES_SHA256 = "56699378366185a7b48a2ea1c3e60df84b3bb8533e849aeaf535f4dc5819abae";
export const OCR_DOWNLOAD_BYTES = 96993731;
export const OCR_PAYLOAD_BYTES = 96993731;
export const OCR_SUPPORT_BYTES = 813501;
export const OCR_INSTALLED_BYTES = 97807232;
export const OCR_INSTALLED_FILES = 62;
export const OCR_EXTRACTED_BYTES = 175173704;
export const OCR_EXTRACTED_FILES = 1717;
export const OCR_PROJECT_DEPS_BYTES = 175173704;
export const OCR_PROJECT_DEPS_FILES = 1717;
export const OCR_MODEL_BYTES = 31824456;
export const OCR_PAYLOAD_JSON = "payload.json";
export const OCR_INTEGRITY_FILE = "integrity.json";
export const OCR_INTEGRITY_SHA256 = "46ec2ae1d177d2f82116b4379a8859fc668b00c98a3fc0876d6a2c48814d6d9c";
export const OCR_MODEL_FILES = Object.freeze([
  {
    name: "PP-OCRv6_det_small.onnx",
    bytes: 9929594,
    sha256: "090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f",
    dest: "rapidocr/models/ppocrv6_small/PP-OCRv6_det_small.onnx",
  },
  {
    name: "PP-OCRv6_rec_small.onnx",
    bytes: 21234383,
    sha256: "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884",
    dest: "rapidocr/models/ppocrv6_small/PP-OCRv6_rec_small.onnx",
  },
  {
    name: "ppocrv6_dict.txt",
    bytes: 74947,
    sha256: "b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d",
    dest: "rapidocr/models/ppocrv6_small/ppocrv6_dict.txt",
  },
  {
    name: "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
    bytes: 585532,
    sha256: "e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c",
    dest: "rapidocr/models/ppocrv6_small/ch_ppocr_mobile_v2.0_cls_mobile.onnx",
  },
]);
export const OCR_PACKAGES = Object.freeze([
  {
    file: "rapidocrlite-5.0.0a18-cp313-cp313-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/1a/44/f8eebac3d11e3f85541cad16cbfc42076267c6bbf6475d9ddc052020ac27/rapidocrlite-5.0.0a18-cp313-cp313-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
      "https://mirrors.aliyun.com/pypi/packages/1a/44/f8eebac3d11e3f85541cad16cbfc42076267c6bbf6475d9ddc052020ac27/rapidocrlite-5.0.0a18-cp313-cp313-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/1a/44/f8eebac3d11e3f85541cad16cbfc42076267c6bbf6475d9ddc052020ac27/rapidocrlite-5.0.0a18-cp313-cp313-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/1a/44/f8eebac3d11e3f85541cad16cbfc42076267c6bbf6475d9ddc052020ac27/rapidocrlite-5.0.0a18-cp313-cp313-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
      "https://files.pythonhosted.org/packages/1a/44/f8eebac3d11e3f85541cad16cbfc42076267c6bbf6475d9ddc052020ac27/rapidocrlite-5.0.0a18-cp313-cp313-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
    ],
    bytes: 18115242,
    sha256: "df3c6f64d0a86e3ad52080416dc6bb9c7f15029dcc67a55ba6d85dc9bbe97495",
    dest: "payload/wheels/rapidocrlite-5.0.0a18-cp313-cp313-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
  },
  {
    file: "onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_aarch64.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/96/c7/26be6be3ebe42597a521645a7bb18701ce0716af87af0cd2c9281d2e84a5/onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_aarch64.whl",
      "https://mirrors.aliyun.com/pypi/packages/96/c7/26be6be3ebe42597a521645a7bb18701ce0716af87af0cd2c9281d2e84a5/onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_aarch64.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/96/c7/26be6be3ebe42597a521645a7bb18701ce0716af87af0cd2c9281d2e84a5/onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_aarch64.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/96/c7/26be6be3ebe42597a521645a7bb18701ce0716af87af0cd2c9281d2e84a5/onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_aarch64.whl",
      "https://files.pythonhosted.org/packages/96/c7/26be6be3ebe42597a521645a7bb18701ce0716af87af0cd2c9281d2e84a5/onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_aarch64.whl",
    ],
    bytes: 23195811,
    sha256: "54d02baff2df38777b4c3cc7af326406fe8b8a48f54720f4c446d2d327920a79",
    dest: "payload/wheels/onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_aarch64.whl",
  },
  {
    file: "numpy-2.5.5-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/57/06/de83b859944409bb9058bc6110581a3d7fc1f54d6df1222744911d7f6b19/numpy-2.5.5-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
      "https://mirrors.aliyun.com/pypi/packages/57/06/de83b859944409bb9058bc6110581a3d7fc1f54d6df1222744911d7f6b19/numpy-2.5.5-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/57/06/de83b859944409bb9058bc6110581a3d7fc1f54d6df1222744911d7f6b19/numpy-2.5.5-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/57/06/de83b859944409bb9058bc6110581a3d7fc1f54d6df1222744911d7f6b19/numpy-2.5.5-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
      "https://files.pythonhosted.org/packages/57/06/de83b859944409bb9058bc6110581a3d7fc1f54d6df1222744911d7f6b19/numpy-2.5.5-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
    ],
    bytes: 15278148,
    sha256: "ae2b8285d0b4eed24739c3ca9ec0fa424a0247489c01e1d5fe2815a599e11d33",
    dest: "payload/wheels/numpy-2.5.5-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
  },
  {
    file: "pillow-13.0.0-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/fb/3c/cd0770e96d20bfd990db024bcbd43897ff3e88da1f4782cf90ea231b1d4f/pillow-13.0.0-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
      "https://mirrors.aliyun.com/pypi/packages/fb/3c/cd0770e96d20bfd990db024bcbd43897ff3e88da1f4782cf90ea231b1d4f/pillow-13.0.0-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/fb/3c/cd0770e96d20bfd990db024bcbd43897ff3e88da1f4782cf90ea231b1d4f/pillow-13.0.0-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/fb/3c/cd0770e96d20bfd990db024bcbd43897ff3e88da1f4782cf90ea231b1d4f/pillow-13.0.0-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
      "https://files.pythonhosted.org/packages/fb/3c/cd0770e96d20bfd990db024bcbd43897ff3e88da1f4782cf90ea231b1d4f/pillow-13.0.0-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
    ],
    bytes: 6515908,
    sha256: "19b66ca0a4d25cc0200b381ce824c7ea090db61427315e73cfb05dbf1b35c369",
    dest: "payload/wheels/pillow-13.0.0-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
  },
  {
    file: "pyyaml-6.0.5-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/d5/a1/945b4de33a198bd0321931e9ef9dc218ca67c384cc6033f11aad5ed4c9c1/pyyaml-6.0.5-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
      "https://mirrors.aliyun.com/pypi/packages/d5/a1/945b4de33a198bd0321931e9ef9dc218ca67c384cc6033f11aad5ed4c9c1/pyyaml-6.0.5-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/d5/a1/945b4de33a198bd0321931e9ef9dc218ca67c384cc6033f11aad5ed4c9c1/pyyaml-6.0.5-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/d5/a1/945b4de33a198bd0321931e9ef9dc218ca67c384cc6033f11aad5ed4c9c1/pyyaml-6.0.5-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
      "https://files.pythonhosted.org/packages/d5/a1/945b4de33a198bd0321931e9ef9dc218ca67c384cc6033f11aad5ed4c9c1/pyyaml-6.0.5-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
    ],
    bytes: 805466,
    sha256: "3979ce0c178aac8e75a6b4f03df9a6fe9d1f0a69b641b820c096ac0c19d96a36",
    dest: "payload/wheels/pyyaml-6.0.5-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
  },
  {
    file: "requests-2.34.2-py3-none-any.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/a0/f4/c67b0b3f1b9245e8d266f0f112c500d50e5b4e83cb6f3b71b6528104182a/requests-2.34.2-py3-none-any.whl",
      "https://mirrors.aliyun.com/pypi/packages/a0/f4/c67b0b3f1b9245e8d266f0f112c500d50e5b4e83cb6f3b71b6528104182a/requests-2.34.2-py3-none-any.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/a0/f4/c67b0b3f1b9245e8d266f0f112c500d50e5b4e83cb6f3b71b6528104182a/requests-2.34.2-py3-none-any.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/a0/f4/c67b0b3f1b9245e8d266f0f112c500d50e5b4e83cb6f3b71b6528104182a/requests-2.34.2-py3-none-any.whl",
      "https://files.pythonhosted.org/packages/a0/f4/c67b0b3f1b9245e8d266f0f112c500d50e5b4e83cb6f3b71b6528104182a/requests-2.34.2-py3-none-any.whl",
    ],
    bytes: 73075,
    sha256: "2a0d60c172f83ac6ab31e4554906c0f3b3588d37b5cb939b1c061f4907e278e0",
    dest: "payload/wheels/requests-2.34.2-py3-none-any.whl",
  },
  {
    file: "urllib3-2.8.1-py3-none-any.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/2a/6c/4df62db7d535c9b55abf7dfc92f86f15234eb82f7f45ce9ffc2be9f70743/urllib3-2.8.1-py3-none-any.whl",
      "https://mirrors.aliyun.com/pypi/packages/2a/6c/4df62db7d535c9b55abf7dfc92f86f15234eb82f7f45ce9ffc2be9f70743/urllib3-2.8.1-py3-none-any.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/2a/6c/4df62db7d535c9b55abf7dfc92f86f15234eb82f7f45ce9ffc2be9f70743/urllib3-2.8.1-py3-none-any.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/2a/6c/4df62db7d535c9b55abf7dfc92f86f15234eb82f7f45ce9ffc2be9f70743/urllib3-2.8.1-py3-none-any.whl",
      "https://files.pythonhosted.org/packages/2a/6c/4df62db7d535c9b55abf7dfc92f86f15234eb82f7f45ce9ffc2be9f70743/urllib3-2.8.1-py3-none-any.whl",
    ],
    bytes: 137362,
    sha256: "12e17a1ecf5a4b92c85b50e43c624b039033bf0ffadb98f77cd8e53fa57b0435",
    dest: "payload/wheels/urllib3-2.8.1-py3-none-any.whl",
  },
  {
    file: "charset_normalizer-3.5.3-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/c2/22/f1d08fb14f5a7cc6ea88cde946136bb58c3d83038385268e541f424544fa/charset_normalizer-3.5.3-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
      "https://mirrors.aliyun.com/pypi/packages/c2/22/f1d08fb14f5a7cc6ea88cde946136bb58c3d83038385268e541f424544fa/charset_normalizer-3.5.3-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/c2/22/f1d08fb14f5a7cc6ea88cde946136bb58c3d83038385268e541f424544fa/charset_normalizer-3.5.3-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/c2/22/f1d08fb14f5a7cc6ea88cde946136bb58c3d83038385268e541f424544fa/charset_normalizer-3.5.3-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
      "https://files.pythonhosted.org/packages/c2/22/f1d08fb14f5a7cc6ea88cde946136bb58c3d83038385268e541f424544fa/charset_normalizer-3.5.3-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
    ],
    bytes: 238899,
    sha256: "fd0341b9dea133d187d7c5a2cd7e21ae6449a7b68ea8c2454f9cf77def11ec1b",
    dest: "payload/wheels/charset_normalizer-3.5.3-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl",
  },
  {
    file: "idna-3.22-py3-none-any.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/30/a7/caf58945e4b58d65a2e1600a58874c054186ed409c4ea39de423a0862dcb/idna-3.22-py3-none-any.whl",
      "https://mirrors.aliyun.com/pypi/packages/30/a7/caf58945e4b58d65a2e1600a58874c054186ed409c4ea39de423a0862dcb/idna-3.22-py3-none-any.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/30/a7/caf58945e4b58d65a2e1600a58874c054186ed409c4ea39de423a0862dcb/idna-3.22-py3-none-any.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/30/a7/caf58945e4b58d65a2e1600a58874c054186ed409c4ea39de423a0862dcb/idna-3.22-py3-none-any.whl",
      "https://files.pythonhosted.org/packages/30/a7/caf58945e4b58d65a2e1600a58874c054186ed409c4ea39de423a0862dcb/idna-3.22-py3-none-any.whl",
    ],
    bytes: 70668,
    sha256: "31a31af1332d71003834bba75d6ace36b5c68932a27e803d745d3fb0e78988e4",
    dest: "payload/wheels/idna-3.22-py3-none-any.whl",
  },
  {
    file: "certifi-2026.11.20-py3-none-any.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/6d/39/5eec3296860b94ac20bb8ed807725b88f6adfab3f343df592afd975f5f86/certifi-2026.11.20-py3-none-any.whl",
      "https://mirrors.aliyun.com/pypi/packages/6d/39/5eec3296860b94ac20bb8ed807725b88f6adfab3f343df592afd975f5f86/certifi-2026.11.20-py3-none-any.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/6d/39/5eec3296860b94ac20bb8ed807725b88f6adfab3f343df592afd975f5f86/certifi-2026.11.20-py3-none-any.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/6d/39/5eec3296860b94ac20bb8ed807725b88f6adfab3f343df592afd975f5f86/certifi-2026.11.20-py3-none-any.whl",
      "https://files.pythonhosted.org/packages/6d/39/5eec3296860b94ac20bb8ed807725b88f6adfab3f343df592afd975f5f86/certifi-2026.11.20-py3-none-any.whl",
    ],
    bytes: 127913,
    sha256: "7422df25243767b9877031a2248cb14d09ddac9beee846f4cef3d5c9191d488f",
    dest: "payload/wheels/certifi-2026.11.20-py3-none-any.whl",
  },
  {
    file: "tqdm-4.70.2-py3-none-any.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/62/3b/1be88874b4a3ba59026e1eb28bf3a1e9b56641162e86cbfd38baeb3282d9/tqdm-4.70.2-py3-none-any.whl",
      "https://mirrors.aliyun.com/pypi/packages/62/3b/1be88874b4a3ba59026e1eb28bf3a1e9b56641162e86cbfd38baeb3282d9/tqdm-4.70.2-py3-none-any.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/62/3b/1be88874b4a3ba59026e1eb28bf3a1e9b56641162e86cbfd38baeb3282d9/tqdm-4.70.2-py3-none-any.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/62/3b/1be88874b4a3ba59026e1eb28bf3a1e9b56641162e86cbfd38baeb3282d9/tqdm-4.70.2-py3-none-any.whl",
      "https://files.pythonhosted.org/packages/62/3b/1be88874b4a3ba59026e1eb28bf3a1e9b56641162e86cbfd38baeb3282d9/tqdm-4.70.2-py3-none-any.whl",
    ],
    bytes: 80326,
    sha256: "5420da0446299e28e4ffacbf567e78f76c304202c830ce2d8333284137ec592e",
    dest: "payload/wheels/tqdm-4.70.2-py3-none-any.whl",
  },
  {
    file: "flatbuffers-26.12.11-py3-none-any.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/e6/7f/bcc7654037a71c703a330be75a85a76b0b548c8d0edbfe092a662d268724/flatbuffers-26.12.11-py3-none-any.whl",
      "https://mirrors.aliyun.com/pypi/packages/e6/7f/bcc7654037a71c703a330be75a85a76b0b548c8d0edbfe092a662d268724/flatbuffers-26.12.11-py3-none-any.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/e6/7f/bcc7654037a71c703a330be75a85a76b0b548c8d0edbfe092a662d268724/flatbuffers-26.12.11-py3-none-any.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/e6/7f/bcc7654037a71c703a330be75a85a76b0b548c8d0edbfe092a662d268724/flatbuffers-26.12.11-py3-none-any.whl",
      "https://files.pythonhosted.org/packages/e6/7f/bcc7654037a71c703a330be75a85a76b0b548c8d0edbfe092a662d268724/flatbuffers-26.12.11-py3-none-any.whl",
    ],
    bytes: 30962,
    sha256: "d66fbef33012bcb895eed8254f91ced8c3d5ef4ed6019ae3fe96195edd53e6b3",
    dest: "payload/wheels/flatbuffers-26.12.11-py3-none-any.whl",
  },
  {
    file: "packaging-26.4-py3-none-any.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/ba/7b/5504f91c9c2733f693d7759e50ede5d27119d4da7e5836c46d3b5ff81d56/packaging-26.4-py3-none-any.whl",
      "https://mirrors.aliyun.com/pypi/packages/ba/7b/5504f91c9c2733f693d7759e50ede5d27119d4da7e5836c46d3b5ff81d56/packaging-26.4-py3-none-any.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/ba/7b/5504f91c9c2733f693d7759e50ede5d27119d4da7e5836c46d3b5ff81d56/packaging-26.4-py3-none-any.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/ba/7b/5504f91c9c2733f693d7759e50ede5d27119d4da7e5836c46d3b5ff81d56/packaging-26.4-py3-none-any.whl",
      "https://files.pythonhosted.org/packages/ba/7b/5504f91c9c2733f693d7759e50ede5d27119d4da7e5836c46d3b5ff81d56/packaging-26.4-py3-none-any.whl",
    ],
    bytes: 140049,
    sha256: "81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2",
    dest: "payload/wheels/packaging-26.4-py3-none-any.whl",
  },
  {
    file: "protobuf-7.37.1-cp310-abi3-manylinux2014_aarch64.whl",
    urls: [
      "https://pypi.tuna.tsinghua.edu.cn/packages/0b/b6/abbc80fa6221c7fd927a65eb7b2e1b2796532f0f275f9af2a43f9dcef36c/protobuf-7.37.1-cp310-abi3-manylinux2014_aarch64.whl",
      "https://mirrors.aliyun.com/pypi/packages/0b/b6/abbc80fa6221c7fd927a65eb7b2e1b2796532f0f275f9af2a43f9dcef36c/protobuf-7.37.1-cp310-abi3-manylinux2014_aarch64.whl",
      "https://mirrors.cloud.tencent.com/pypi/packages/0b/b6/abbc80fa6221c7fd927a65eb7b2e1b2796532f0f275f9af2a43f9dcef36c/protobuf-7.37.1-cp310-abi3-manylinux2014_aarch64.whl",
      "https://repo.huaweicloud.com/repository/pypi/packages/0b/b6/abbc80fa6221c7fd927a65eb7b2e1b2796532f0f275f9af2a43f9dcef36c/protobuf-7.37.1-cp310-abi3-manylinux2014_aarch64.whl",
      "https://files.pythonhosted.org/packages/0b/b6/abbc80fa6221c7fd927a65eb7b2e1b2796532f0f275f9af2a43f9dcef36c/protobuf-7.37.1-cp310-abi3-manylinux2014_aarch64.whl",
    ],
    bytes: 359446,
    sha256: "c494ba8431716cae99d878cf5c7bacb778e4037b0da3c9b060e93e799705801b",
    dest: "payload/wheels/protobuf-7.37.1-cp310-abi3-manylinux2014_aarch64.whl",
  },
  {
    file: "PP-OCRv6_det_small.onnx",
    urls: [
      "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv6/det/PP-OCRv6_det_small.onnx",
      "https://modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv6/det/PP-OCRv6_det_small.onnx",
      "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.2/onnx/PP-OCRv6/det/PP-OCRv6_det_small.onnx",
      "https://modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.2/onnx/PP-OCRv6/det/PP-OCRv6_det_small.onnx",
    ],
    bytes: 9929594,
    sha256: "090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f",
    dest: "payload/models/PP-OCRv6_det_small.onnx",
  },
  {
    file: "PP-OCRv6_rec_small.onnx",
    urls: [
      "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv6/rec/PP-OCRv6_rec_small.onnx",
      "https://modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv6/rec/PP-OCRv6_rec_small.onnx",
      "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.2/onnx/PP-OCRv6/rec/PP-OCRv6_rec_small.onnx",
      "https://modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.2/onnx/PP-OCRv6/rec/PP-OCRv6_rec_small.onnx",
    ],
    bytes: 21234383,
    sha256: "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884",
    dest: "payload/models/PP-OCRv6_rec_small.onnx",
  },
  {
    file: "ppocrv6_dict.txt",
    urls: [
      "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/paddle/PP-OCRv6/rec/PP-OCRv6_rec_small/ppocrv6_dict.txt",
      "https://modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/paddle/PP-OCRv6/rec/PP-OCRv6_rec_small/ppocrv6_dict.txt",
      "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.2/paddle/PP-OCRv6/rec/PP-OCRv6_rec_small/ppocrv6_dict.txt",
      "https://modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.2/paddle/PP-OCRv6/rec/PP-OCRv6_rec_small/ppocrv6_dict.txt",
    ],
    bytes: 74947,
    sha256: "b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d",
    dest: "payload/models/ppocrv6_dict.txt",
  },
  {
    file: "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
    urls: [
      "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_mobile.onnx",
      "https://modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_mobile.onnx",
      "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.2/onnx/PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_mobile.onnx",
      "https://modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.2/onnx/PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_mobile.onnx",
    ],
    bytes: 585532,
    sha256: "e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c",
    dest: "payload/models/ch_ppocr_mobile_v2.0_cls_mobile.onnx",
  },
]);
