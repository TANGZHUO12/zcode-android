# 水彩极简 UI 图标与表面素材提示词表（独立流水线，不影响 素材/gen/prompts.sh，，独立维护）。
# 51 个语义 ID 与现有 ALL_ICONS 完全一致、顺序一致。
# 风格：纸白留白为底，墨线负责识别，透明水彩只做关键承托；多语义色，不是全蓝。
#   - 水蓝：新建 / 发送 / 主行动 / 焦点
#   - 嫩叶绿：项目与文件内容
#   - 青绿：数据、存储、安全、浏览与采集、图像
#   - 暖黄：工作流、自动化、命令与终端、统计
#   - 杏粉：设置、个人、通用、外观、反馈
#   - 玫粉：对话、市场、插件、个性化
#   - 淡紫：模型、技能、连接（MCP）、语言与运行时工具
# 每个图标的「主色 / 辅色」固定写在 color_of 里，清单文档与校验器都以这里为准。
# 所有图标都不含文字、字母、数字、Logo、水印、动物、角色。
#
# 已确认样张（2026-12 第二轮审美确认）的原始提示词逐字保存在 gen/confirmed/<id>.txt，
# 这些 ID 的序号 1 直接读取该文件，保证重跑时提示词与样张完全一致、不被改写。

WC_GEN_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
CONFIRMED_DIR="$WC_GEN_DIR/confirmed"

# 画布上的两张风格参考节点（只借鉴水彩、墨线、配色与留白关系，不复制任何动物 / 角色 / 水印）。
REF_NAMES=("参考-水彩猴子" "参考-水彩恐龙")
REF_MENTION='参考 {{Node "参考-水彩猴子"}} 与 {{Node "参考-水彩恐龙"}}'

ALL_ICONS="
dock-new-task dock-workflow dock-market dock-projects dock-settings dock-account
tab-chat tab-preview tab-files
set-general set-appearance set-model set-browser set-permissions set-vault
set-personalization set-behavior set-memory set-subagents set-plugin set-mcp set-skill set-commands set-hooks
set-usage set-projects set-archives
set-terminal set-nas set-documents set-cli set-feedback tab-terminal
browser-screenshot browser-record
tool-libtv tool-python tool-ffmpeg
tool-rust tool-curl
tool-jdk
tool-dart
tool-r tool-octave tool-php
tool-imagemagick tool-dotnet
tool-sqlline tool-ssh
tool-ocr tool-latex
"

# 表面素材：资源名 = watercolor_<id>，放在 drawable-nodpi。顺序即清单顺序。
# 命名只有两种后缀写法：无后缀（浅色 / 单一）与 _dark（深色专用，单独生成，不反色）。
ALL_SURFACES="
frame_card frame_card_dark
frame_dialog frame_dialog_dark
frame_menu frame_menu_dark
frame_input frame_input_dark
frame_input_focus frame_input_focus_dark
frame_input_error frame_input_error_dark
button_primary button_primary_dark
button_secondary button_secondary_dark
button_danger button_danger_dark
divider divider_dark
accent_blue accent_green accent_yellow accent_pink accent_purple
loading
"

# ---------------------------------------------------------------- 图标：名称 / 位置 / 主体 / 颜色

icon_name_of() {
  case "$1" in
    dock-new-task) echo "新建任务" ;; dock-workflow) echo "工作流" ;; dock-market) echo "插件市场" ;;
    dock-projects) echo "项目" ;; dock-settings) echo "设置" ;; dock-account) echo "账户" ;;
    tab-chat) echo "对话" ;; tab-preview) echo "预览" ;; tab-files) echo "文件" ;;
    set-general) echo "通用" ;; set-appearance) echo "外观" ;; set-model) echo "模型" ;;
    set-browser) echo "浏览器" ;; set-permissions) echo "权限" ;; set-vault) echo "密码箱" ;;
    set-personalization) echo "个性化" ;; set-behavior) echo "行为" ;; set-memory) echo "记忆" ;;
    set-subagents) echo "子智能体" ;; set-plugin) echo "插件" ;; set-mcp) echo "MCP 连接" ;;
    set-skill) echo "技能" ;; set-commands) echo "命令" ;; set-hooks) echo "钩子" ;;
    set-usage) echo "用量" ;; set-projects) echo "项目管理" ;; set-archives) echo "归档" ;;
    set-terminal) echo "终端" ;; set-nas) echo "NAS 存储" ;; set-documents) echo "文档" ;;
    set-cli) echo "命令行工具" ;; set-feedback) echo "问题反馈" ;; tab-terminal) echo "终端" ;;
    browser-screenshot) echo "截图" ;; browser-record) echo "录屏" ;;
    tool-libtv) echo "LibTV 画布" ;; tool-python) echo "Python 脚本" ;; tool-ffmpeg) echo "音视频转换" ;;
    tool-rust) echo "Rust 工具链" ;; tool-curl) echo "网络请求" ;; tool-jdk) echo "Java 运行环境" ;;
    tool-dart) echo "Dart 语言" ;; tool-r) echo "R 统计语言" ;; tool-octave) echo "数值计算" ;; tool-php) echo "PHP 脚本" ;;
    tool-imagemagick) echo "图像处理" ;; tool-dotnet) echo ".NET 运行环境" ;;
    tool-sqlline) echo "SQL 命令行" ;; tool-ssh) echo "SSH 远程连接" ;;
    tool-ocr) echo "文字识别" ;; tool-latex) echo "LaTeX 排版" ;;
    *) return 1 ;;
  esac
}

icon_where_of() {
  case "$1" in
    dock-*) echo "左侧导航" ;;
    tab-*) echo "项目页的标签" ;;
    browser-*) echo "浏览器面板工具条" ;;
    tool-*) echo "设置里的命令行工具列表" ;;
    set-*) echo "设置分区的顶条" ;;
    *) return 1 ;;
  esac
}

# 主色|辅色（辅色可为空，表示只用一种水彩）。色名必须属于 COLOR_FAMILIES 里登记的写法。
color_of() {
  case "$1" in
    # 水蓝：新建 / 发送类
    dock-new-task) echo "水蓝|" ;;
    # 暖黄：工作流、自动化、命令与终端、统计
    dock-workflow) echo "暖黄|杏色" ;;
    set-commands|set-hooks|set-behavior|set-subagents|set-cli|set-terminal|tab-terminal|set-usage|tool-curl) echo "暖黄|杏色" ;;
    # 淡紫：市场、对话插件类之外的「模型 / 技能 / 连接 / 运行时」
    dock-market) echo "淡紫|玫粉" ;;
    set-model|set-skill|set-mcp) echo "淡紫|玫粉" ;;
    tool-libtv|tool-python|tool-php|tool-dart|tool-rust|tool-r|tool-octave|tool-dotnet) echo "淡紫|玫粉" ;;
    # 嫩叶绿：项目与文件内容
    dock-projects|tab-files|set-projects|set-documents|tool-latex) echo "嫩叶绿|青绿" ;;
    # 青绿：数据、存储、安全、浏览与采集、图像
    tab-preview|set-browser|browser-screenshot|browser-record) echo "青绿|嫩叶绿" ;;
    set-permissions|set-vault|set-memory|set-archives|set-nas) echo "青绿|嫩叶绿" ;;
    tool-sqlline|tool-ssh|tool-ocr|tool-ffmpeg|tool-imagemagick) echo "青绿|嫩叶绿" ;;
    # 杏粉：设置、个人、通用、外观、反馈
    dock-settings|dock-account|set-general|set-appearance|set-feedback|tool-jdk) echo "杏粉|珊瑚橙" ;;
    # 玫粉：对话、插件、个性化
    tab-chat|set-plugin|set-personalization) echo "玫瑰粉|淡紫" ;;
    *) return 1 ;;
  esac
}

# 色族登记：色名 -> 色族（校验与文档用）。一个色族可含多个具体色名；
# 珊瑚红只用于危险 / 错误语义（按钮、输入框错误态），不用于任何图标。
color_family_of() {
  case "$1" in
    水蓝|蓝色) echo "blue" ;;
    嫩叶绿|绿色) echo "green" ;;
    青绿|青绿色) echo "teal" ;;
    暖黄|暖黄色|杏色) echo "yellow" ;;
    杏粉|珊瑚橙) echo "apricot" ;;
    珊瑚红) echo "coral" ;;
    玫瑰粉|玫粉|粉紫色) echo "pink" ;;
    淡紫|紫色) echo "purple" ;;
    *) return 1 ;;
  esac
}

color_rule_of() {
  case "$1" in
    blue) echo "蓝色必须清楚可见" ;;
    green) echo "绿色必须清楚可见，不能变成蓝色或蓝绿色为主" ;;
    teal) echo "青绿色必须清楚可见，不能变成蓝色为主" ;;
    yellow) echo "暖黄必须清楚可见，不能使用蓝色" ;;
    apricot) echo "暖色必须清楚可见，不能使用蓝色" ;;
    pink) echo "粉紫色必须清楚可见，不能使用蓝色" ;;
    purple) echo "紫色必须清楚可见，不能使用蓝色" ;;
    *) return 1 ;;
  esac
}

# 主体描述：小尺寸优先，只写一个简单轮廓 + 一两个内部元素。
# 不写任何动物、角色、字母、数字或品牌标志（PHP 不用大象，Python 不用蛇，Rust 不用螃蟹，JDK 不用公爵）。
subject_of() {
  case "$1" in
    # ---- 左侧 dock ----
    dock-new-task) echo "一个清晰的手绘加号，加号压在一小片轻透水蓝色水彩晕染上，语义简单直接" ;;
    dock-workflow) echo "三个简洁的手绘圆形节点和两条有方向的连接线，形成容易理解的小型流程，不要复杂图表" ;;
    dock-market) echo "一间简洁的手绘小店铺门面：上方一道条纹遮阳篷，下面一扇小门和一扇小窗" ;;
    dock-projects) echo "一个容易辨认的手绘文件夹轮廓，中央可有轻薄暖白，不要纸张、文字或其中内容" ;;
    dock-settings) echo "一个结构清楚的手绘齿轮，中央留出明显圆孔，齿数适中、齿形圆钝" ;;
    dock-account) echo "一个极简的圆形头像符号：一个圆形头部轮廓和下方一段肩膀弧线，像界面里通用的账户图标，不画五官" ;;
    # ---- 项目列表页的三个标签页 ----
    tab-chat) echo "一个简洁的手绘对话气泡，气泡内部完全留空，不要三个点、文字或其他内容" ;;
    tab-preview) echo "一只简洁的眼睛符号：杏仁形眼眶，中间一个圆形瞳孔，不要睫毛" ;;
    tab-files) echo "一张简洁的纸页，右上角折起一个小三角，纸上有三条短横线" ;;
    # ---- 设置的分区：基础设置 ----
    set-general) echo "一块圆角小面板，面板上三条滑杆：两条横的一条竖的，每条滑杆带一个圆形滑钮" ;;
    set-appearance) echo "一个简洁的调色盘：椭圆盘身，边上缺一个拇指孔，盘上两颗颜料点，盘边斜靠一支小画笔" ;;
    set-model) echo "一枚简洁的芯片：圆角方形，四边各伸出两根短引脚，芯片中央一个小圆点" ;;
    set-browser) echo "一个简洁的地球仪：圆球上几块大陆色块，球下一根短支柱和一道弧形支架" ;;
    set-permissions) echo "一把斜放的手绘钥匙：圆形环柄，长长的匙身，末端两个方齿" ;;
    set-vault) echo "一只圆角方形的小保险箱：正面一扇门，门中央一个圆形转盘，顶部一个小把手" ;;
    # ---- 设置的分区：智能体能力 ----
    set-personalization) echo "一张圆角小卡片，卡片左上角一个圆形头像符号，右侧两条短横线，右下角斜放一支小铅笔" ;;
    set-behavior) echo "一个方头方脑的机器人图标：方形脑袋、两只圆眼睛、头顶一根小天线，身前横着一把小扳手" ;;
    set-memory) echo "一个简洁的大脑轮廓：上圆下收，里面几道弯弯的沟回线，水彩只涂在轮廓内的一侧" ;;
    set-subagents) echo "两个并排的方头小机器人图标，一个大一点一个小一点，各有一双圆眼睛和头顶一根小天线" ;;
    set-plugin) echo "三块圆角积木叠成的小堆：下面两块并排，上面居中压一块" ;;
    set-mcp) echo "一根弯成 S 形的数据线，两端各一个方形插头" ;;
    set-skill) echo "一根斜放的魔法棒，棒尖迸出两颗四角星" ;;
    set-commands) echo "一个简洁的终端窗口：圆角矩形，顶部一条标题栏和两个小圆点，窗内一个右尖括号和一条短下划线，没有字母" ;;
    set-hooks) echo "一枚简洁的船锚：顶部一个小圆环，中间一根竖杆，底部两臂弯成对称弧形" ;;
    # ---- 设置的分区：数据与统计 ----
    set-usage) echo "一张简洁的柱状图：三根高低不同的圆角柱并排，底下一条基线" ;;
    set-projects) echo "一个三层的小抽屉柜：三只抽屉整齐排列，每只抽屉中央一个圆形小拉手" ;;
    set-archives) echo "一只圆角的档案箱：盖子微微掀开，正面贴一块空白标签牌" ;;
    # ---- 终端、NAS 辅助、应用文档、反馈 ----
    set-terminal) echo "一个简洁的小键盘：三排圆角键帽，最下面一条长空格键，键盘上方一个右尖括号和一条短下划线，没有字母" ;;
    set-nas) echo "一台双层的小机箱：正面两排小圆灯，机箱顶上放一朵小云，云和机箱之间一条短竖线" ;;
    set-documents) echo "三张纸页微微错开叠放，最上面那张右上角折起，纸上有三条短横线，左侧探出一枚书签标签" ;;
    set-cli) echo "一个简洁的终端窗口：顶部一条标题栏，窗内一个右尖括号和一条短下划线，窗口右下角斜靠一把小扳手，没有字母" ;;
    set-feedback) echo "一只正面朝前的信封：封口是一个大三角，右上角一枚方形小邮票" ;;
    tab-terminal) echo "一台简洁的小显示器：圆角矩形边框，屏幕内一个右尖括号和一条短下划线，底下一个小的底座，没有字母" ;;
    # ---- 浏览器面板工具条 ----
    browser-screenshot) echo "一台简洁的相机：正面一个大圆镜头，相机顶上冒出一张小照片" ;;
    browser-record) echo "一台简洁的摄像机：右侧一个大圆镜头，机身左上方一枚录制小圆点" ;;
    # ---- 设置 → 命令行工具 ----
    tool-libtv) echo "一块圆角的画框，框内一座小山和一轮圆日，画框右下角斜靠一支小画笔" ;;
    tool-python) echo "一个简洁的脚本窗口：圆角矩形，顶部一条标题栏和两个小圆点，窗内两行由长到短的圆头短横线和一个右尖括号，没有字母" ;;
    tool-ffmpeg) echo "一卷竖向的胶片：左右各一排小方孔，正中一个播放三角，胶片下方三条高低不一的音波竖条" ;;
    tool-rust) echo "一把斜放的扳手压在一枚六角螺母上" ;;
    tool-curl) echo "两支上下并排的粗线条箭头：上面一支向右，下面一支向左，箭头是圆头的" ;;
    tool-jdk) echo "一只咖啡杯：杯身一道横带，右侧一个杯柄，杯口冒出两缕弯弯的热气" ;;
    tool-dart) echo "一个圆形飞镖靶：三圈同心圆，一支飞镖从右上斜插在靶心" ;;
    tool-r) echo "一条左右对称的钟形曲线：曲线下方一片水彩，曲线底下一条短基线，没有坐标轴和数字" ;;
    tool-octave) echo "一台正面朝前的计算器：上方一块小屏幕，屏幕里一条波浪曲线，下方整齐排列九个圆角小按键，没有数字" ;;
    tool-php) echo "一对左右对称、圆头弯折的粗线条括号，像两只相向的月牙，中间夹着两条短横线，没有字母" ;;
    tool-imagemagick) echo "一顶简洁的尖顶魔法帽，帽身一道色带，帽尖右侧两颗小四角星" ;;
    tool-dotnet) echo "一枚六边形徽章，徽章内部三颗圆点用细线连成一个三角形" ;;
    tool-sqlline) echo "一只圆胖的数据库圆柱：顶部椭圆盖、两道弧形分层，右侧贴一张三行两列的小方格表，没有数字" ;;
    tool-ssh) echo "一把斜放的钥匙（圆形环柄、末端两枚方齿）和一只小挂锁（顶部半圆锁梁）" ;;
    tool-ocr) echo "一张纸页，纸上有三条短横线，纸中央压着一枚放大镜，镜片内是几个清楚的小方块" ;;
    tool-latex) echo "一张竖向的排版稿纸：右上角折角，纸上一条分数横线，横线上下各一颗小圆点，没有字母和数字" ;;
    *) return 1 ;;
  esac
}

# 序号 2 及以后：更严的重画要求（第二轮评审结论：齿轮和流程线在小尺寸下细节掉得最快）。
RETRY_REINFORCE="重画要求：造型更简、轮廓更大更粗，减少细节和小元素，只保留主体本身，不要额外添加圆点、星芒、边框或任何其他元素；严格无字，画面中不出现任何文字、字母、数字、Logo 或水印；不要动物，不要角色"

retry_subject_of() {
  case "$1" in
    dock-settings) echo "一个手绘齿轮，只有六个圆钝的大齿，齿形又大又圆，中央一个很大的圆孔" ;;
    dock-workflow) echo "三个手绘圆形节点用两条带箭头的短直线依次连成一行，节点大、连线短而粗" ;;
    set-commands|set-cli|tab-terminal|set-terminal|tool-python) echo "一个圆角矩形窗口，顶部一条标题栏，窗内只有一个又粗又大的右尖括号和一条短下划线，没有别的元素，没有字母" ;;
    # 第一次生成把钟形涂成了实心的紫色山包：这次明确要「一条墨线画出的曲线」，内部只留极淡水彩。
    tool-r) echo "一条用深灰黑粗墨线画出的钟形曲线：像一座左右对称的圆润山峰的轮廓线，线条清楚、是线而不是实心色块；曲线内部只铺一层极淡的淡紫水彩并留出大片空白，曲线底下一条短短的墨线横轴，曲线左右两侧各点缀一颗小小的圆点，没有坐标轴刻度和数字" ;;
    set-behavior) echo "一个方头方脑的机器人图标：方形脑袋上只有两个圆点眼睛，没有嘴、没有表情、没有脸颊，头顶一根小天线，身前横着一把小扳手；它是一个界面符号，不是角色" ;;
    set-subagents) echo "两个并排的方头小机器人图标，一个大一点一个小一点：方形脑袋上各只有两个圆点眼睛，没有嘴、没有表情、没有脸颊，头顶各一根小天线；它们是界面符号，不是角色" ;;
    *) subject_of "$1" || return 1 ;;
  esac
}

ICON_TAIL="透明背景，无贴纸白边、无阴影、无立体效果。不要文字、字母、数字、Logo、水印、动物、人物、场景、额外装饰或多个图标。"

# prompt_of <id> [序号]
prompt_of() {
  local id="$1" n="${2:-1}" name where subject primary secondary family rule
  if ! name="$(icon_name_of "$id")"; then echo "没有这个图标: $id" >&2; return 1; fi
  if [ "$n" -eq 1 ] && [ -f "$CONFIRMED_DIR/$id.txt" ]; then
    # 已确认样张：序号 1 逐字使用原始提示词
    command cat -- "$CONFIRMED_DIR/$id.txt"
    return 0
  fi
  where="$(icon_where_of "$id")"
  local colors
  colors="$(color_of "$id")"
  primary="${colors%%|*}"
  secondary="${colors#*|}"
  family="$(color_family_of "$primary")"
  rule="$(color_rule_of "$family")"
  local retry_block=""
  if [ "$n" -ge 2 ]; then
    subject="$(retry_subject_of "$id")"
    retry_block="${RETRY_REINFORCE}。"
  else
    subject="$(subject_of "$id")"
  fi
  local color_phrase="配轻薄${primary}水彩晕染"
  if [ -n "$secondary" ]; then color_phrase="配轻薄${primary}与少量${secondary}水彩叠色"; fi
  printf '为 Android App「涂鸦zcode」的“水彩极简”美术风格生成一枚“%s”功能图标，用于小尺寸%s。核心图形只有%s，%s，%s。%s%s 的透明水彩、自由深灰黑墨线和大量留白，只借鉴画法，不复制动物、角色、围巾、构图或水印。图标采用自由但清楚的深灰黑墨线勾出轮廓，水彩色块轻薄、边缘略有不规则，主体居中并保留充分透明负空间，小尺寸仍能一眼认出。%s' \
    "$name" "$where" "$subject" "$color_phrase" "$rule" "$retry_block" "$REF_MENTION" "$ICON_TAIL"
}

# ---------------------------------------------------------------- 表面素材

# 用途分类：frame_clear（外框，中央透明）/ frame_fill（外框，中央不透明纸面）/ stroke（横向笔触）/ button（按钮水彩面）/ loading（加载圆环）
surface_kind_of() {
  case "$1" in
    frame_card|frame_card_dark) echo "frame_clear" ;;
    frame_dialog|frame_dialog_dark|frame_menu|frame_menu_dark) echo "frame_fill" ;;
    frame_input|frame_input_dark|frame_input_focus|frame_input_focus_dark|frame_input_error|frame_input_error_dark) echo "frame_fill" ;;
    button_*) echo "button" ;;
    divider|divider_dark|accent_*) echo "stroke" ;;
    loading) echo "loading" ;;
    *) return 1 ;;
  esac
}

# 生成比例（Seedream 5.5 枚举值）
surface_ratio_of() {
  case "$1" in
    frame_card|frame_card_dark|frame_dialog|frame_dialog_dark) echo "4:3" ;;
    frame_menu|frame_menu_dark) echo "3:4" ;;
    frame_input*) echo "21:9" ;;
    button_*) echo "21:9" ;;
    divider|divider_dark|accent_*) echo "16:9" ;;
    loading) echo "1:1" ;;
    *) return 1 ;;
  esac
}

# light / dark
surface_mode_of() {
  case "$1" in
    *_dark) echo "dark" ;;
    *) echo "light" ;;
  esac
}

# 表面主色（用于色彩校验）：与图标色族同一套色名。
surface_color_of() {
  case "$1" in
    frame_card|frame_card_dark) echo "水蓝" ;;
    frame_dialog|frame_dialog_dark) echo "杏粉" ;;
    frame_menu) echo "嫩叶绿" ;;
    frame_menu_dark) echo "嫩叶绿" ;;
    frame_input|frame_input_dark) echo "青绿" ;;
    frame_input_focus|frame_input_focus_dark) echo "水蓝" ;;
    frame_input_error|frame_input_error_dark) echo "珊瑚红" ;;
    button_primary|button_primary_dark) echo "水蓝" ;;
    button_secondary) echo "青绿" ;;
    button_secondary_dark) echo "青绿" ;;
    button_danger|button_danger_dark) echo "珊瑚红" ;;
    divider|divider_dark) echo "嫩叶绿" ;;
    accent_blue) echo "水蓝" ;; accent_green) echo "嫩叶绿" ;; accent_yellow) echo "暖黄" ;;
    accent_pink) echo "玫瑰粉" ;; accent_purple) echo "淡紫" ;;
    loading) echo "水蓝" ;;
    *) return 1 ;;
  esac
}

SURFACE_TAIL="透明背景，无纸张、无阴影、无贴纸白边、无立体效果。不要文字、字母、数字、Logo、水印、动物、人物、场景、按钮、图标或其他装饰。"
SURFACE_REF="${REF_MENTION} 的透明水彩、轻快墨线和低饱和配色，只借鉴画法，不复制动物、角色、围巾或水印"

# 表面的重画补强：通用要求 + 针对上一次实际问题的强调（按资产追加）。
retry_note_of() {
  local generic="重画要求：只保留描述的这一个元素，线条更简、更连续、更完整，不要任何多余的小点、色斑或装饰；严格无字。"
  local n="${2:-2}"
  case "$1" in
    frame_card_dark) echo "${generic}外框以内必须是完全透明的镂空，绝对不要在框内填充深色或任何底色。" ;;
    frame_card) echo "${generic}外框以内必须是完全透明的镂空，绝对不要在框内填充任何底色。" ;;
    frame_dialog|frame_dialog_dark) echo "${generic}外框上边线下方必须保留一条独立的标题分隔线。" ;;
    frame_input*) echo "${generic}整个元素横向占满画面宽度，高度低而扁长。" ;;
    button_primary*) echo "${generic}整块水彩面颜色连续、横向占满画面宽度，中间不要挖空、不要留白、不要变成空心边框。" ;;
    button_secondary*) echo "${generic}横向占满画面宽度，高度低而扁长。" ;;
    button_danger*)
      # 第二次（button_danger_dark）把应用名称写进了按钮里：第三次起明确禁止，并且开头的 App 名称也去掉（见 surface_prompt_of）。
      if [ "$n" -ge 3 ]; then
        echo "${generic}整块水彩面颜色连续、横向占满画面宽度，中间不要挖空、不要留白、不要变成空心边框；颜色是柔和低饱和的珊瑚色，不是鲜红色。画面里只有这一块水彩色块，绝对不要出现任何文字、字样、字母、数字或品牌名称，不要把应用名字写进按钮。"
      else
        echo "${generic}整块水彩面颜色连续、横向占满画面宽度，中间不要挖空、不要留白、不要变成空心边框；颜色是柔和低饱和的珊瑚色，不是鲜红色。"
      fi ;;
    divider_dark) echo "${generic}线条以外的整个画面必须完全透明，绝对不要任何深色底块、色块或背景；只有一条细线和小面积彩色点缀。" ;;
    divider) echo "${generic}线条以外必须完全透明，只有一条细线和小面积彩色点缀。" ;;
    accent_*) echo "${generic}笔触要细长：高度低、横向贯穿，中央略厚、两端自然收细。" ;;
    loading) echo "${generic}圆环居中、粗细均匀，三段笔触之间留出清楚的空隙，中心完全透明。" ;;
    *) echo "$generic" ;;
  esac
}

# surface_prompt_of <id> [序号]
surface_prompt_of() {
  local id="$1" n="${2:-1}" mode
  if ! surface_kind_of "$id" >/dev/null; then echo "没有这个表面素材: $id" >&2; return 1; fi
  if [ "$n" -eq 1 ] && [ -f "$CONFIRMED_DIR/$id.txt" ]; then
    command cat -- "$CONFIRMED_DIR/$id.txt"
    return 0
  fi
  mode="$(surface_mode_of "$id")"
  local retry=""
  if [ "$n" -ge 2 ]; then
    retry="$(retry_note_of "$id" "$n")"
  fi
  # 第三次及以后：去掉开头的 App 名称（button_danger_dark 第二次把「涂鸦zcode」写进了按钮里）。
  local head="为 Android App「涂鸦zcode」的“水彩极简”美术风格"
  if [ "$n" -ge 3 ]; then head="为“水彩极简”美术风格"; fi
  # 2026-12-22 素材修正：长英文标题在固定 44dp 标题线下会换行压线，用户明确不加测量 / 不改交互。
  # 对话框浅 / 深外框保留多彩手绘外框与绿 / 黄 / 粉角部晕染，但彻底去掉内部横向标题分隔线。
  # 序号 1（含浅色已确认样张导入）的提示词保持不变，只有序号 2 及以上走这里。
  if [ "$n" -ge 2 ] && { [ "$id" = "frame_dialog" ] || [ "$id" = "frame_dialog_dark" ]; }; then
    local extra=""
    if [ "$n" -ge 3 ]; then extra="特别强调：框内只有平整纸面，从上到下没有任何横线或分割线。"; fi
    if [ "$id" = "frame_dialog_dark" ]; then
      printf '%s生成一个横向的深色模式对话框专用外框素材，不是图标、不是插画。画面只包含一圈轻微不规则的米白色浅手绘外框线（在深墨蓝灰的深色界面上清楚可见，不是把浅色边框反色），圆角自然但不过度弯曲；外框内部填充平整的深墨蓝灰色不透明底色，整个框内完全留空，只有这一圈外框，绝对不要标题分隔线、内部横线或任何横向分割线，框内不要任何文字、字母、数字或内容。只在左上角使用少量明亮的嫩叶绿透明水彩，在右上角使用少量暖黄透明水彩，在右下角使用少量杏粉透明水彩，其余边缘保持安静，不能全框铺满彩色，不能使用蓝色为主。%s。外框完整、不裁切，轻薄、无厚纸纹、无阴影、无贴纸白边；外框以外的四周保持透明。%s%s' "$head" "$SURFACE_REF" "$extra" "$SURFACE_TAIL"
    else
      printf '%s生成一个横向对话框专用外框素材，不是图标、不是插画。画面只包含一圈轻微不规则的深灰黑手绘外框线，圆角自然但不过度弯曲；外框内部是平整的暖白色不透明纸面，整个框内完全留空，只有这一圈外框，绝对不要标题分隔线、内部横线或任何横向分割线，框内不要任何文字、字母、数字或内容。只在左上角使用少量嫩叶绿透明水彩，在右上角使用少量暖黄透明水彩，在右下角使用少量杏粉透明水彩，其余边缘保持安静，不能全框铺满彩色，不能使用蓝色为主。%s。外框完整、不裁切，轻薄、无厚纸纹、无阴影、无贴纸白边；外框以外的四周保持透明。%s%s' "$head" "$SURFACE_REF" "$extra" "$SURFACE_TAIL"
    fi
    return 0
  fi
  case "$id" in
    frame_card_dark)
      printf '%s生成一个可横向适配的深色模式卡片表面元素，不是图标、不是插画。画面只包含一个横向圆角矩形的轻盈手绘边框，中央完全透明并保持大面积空白，四角圆润但略有自然差异；一条细而清楚的米白色浅墨线构成主要边界（专为深墨蓝灰的深色界面设计，在深色背景上清楚可见，不是把浅色边框反色），只在左上角和右下边缘叠少量明亮的水蓝色透明水彩，中央不要填色。%s。边框完整、不裁切，能作为深墨蓝灰色阅读卡片的外缘，视觉安静，不要厚重撕纸、纸纹、贴纸白边、阴影或立体效果。%s%s' "$head" "$SURFACE_REF" "$retry" "$SURFACE_TAIL" ;;
    frame_dialog_dark)
      printf '%s生成一个横向的深色模式对话框专用外框与标题分隔线素材，不是图标、不是插画。外框内部填充平整的深墨蓝灰色不透明底色（像深夜的蓝黑墨水纸面），内部没有任何文字或内容。外框采用轻微不规则的米白色浅手绘线，圆角自然但不过度弯曲；标题区域下缘另有一条略细、略不完全平直的米白色手绘分隔线，与浅色对话框结构完全对应。只在左上角使用少量明亮的嫩叶绿透明水彩，在右上角使用少量暖黄透明水彩，在右下角使用少量杏粉透明水彩，其余边缘保持安静，不能全框铺满彩色，不能使用蓝色为主。%s。外框和分隔线完整、不裁切，轻薄、无厚纸纹、无阴影、无贴纸白边；外框以外的四周保持透明。%s%s' "$head" "$SURFACE_REF" "$retry" "$SURFACE_TAIL" ;;
    frame_menu)
      printf '%s生成一个纵向适配的弹出菜单外框素材，不是图标、不是插画。画面只包含一个竖向圆角矩形的轻盈手绘边框，边框内部是平整的暖白色不透明纸面，内部没有任何文字、内容或分隔线；一条细而清楚的深灰黑墨线构成主要边界，四角圆润但略有自然差异；只在左上角叠少量嫩叶绿透明水彩，其余边缘保持安静。%s。边框完整、不裁切，能作为弹出菜单的外缘，视觉安静，不要厚重撕纸、纸纹、贴纸白边、阴影或立体效果；边框以外的四周保持透明。%s%s' "$head" "$SURFACE_REF" "$retry" "$SURFACE_TAIL" ;;
    frame_menu_dark)
      printf '%s生成一个纵向适配的深色模式弹出菜单外框素材，不是图标、不是插画。画面只包含一个竖向圆角矩形的轻盈手绘边框，边框内部是平整的深墨蓝灰色不透明底色，内部没有任何文字、内容或分隔线；一条细而清楚的米白色浅手绘线构成主要边界（在深色背景上清楚可见，不是反色），四角圆润但略有自然差异；只在左上角叠少量明亮的嫩叶绿透明水彩，其余边缘保持安静。%s。边框完整、不裁切，不要厚重撕纸、纸纹、贴纸白边、阴影或立体效果；边框以外的四周保持透明。%s%s' "$head" "$SURFACE_REF" "$retry" "$SURFACE_TAIL" ;;
    frame_input|frame_input_dark|frame_input_focus|frame_input_focus_dark|frame_input_error|frame_input_error_dark)
      local fill line glow
      if [ "$mode" = dark ]; then fill="深墨蓝灰色不透明底色"; line="米白色浅手绘线"; else fill="暖白色不透明纸面"; line="深灰黑手绘墨线"; fi
      case "$id" in
        frame_input_focus*) if [ "$mode" = dark ]; then glow="沿边框外缘叠一圈明显但轻薄的明亮水蓝色透明水彩晕染，表示聚焦状态"; else glow="沿边框外缘叠一圈明显但轻薄的水蓝色透明水彩晕染，表示聚焦状态"; fi ;;
        frame_input_error*) if [ "$mode" = dark ]; then glow="沿边框外缘叠一圈明显但轻薄的明亮珊瑚红色透明水彩晕染，表示错误状态"; else glow="沿边框外缘叠一圈明显但轻薄的珊瑚红色透明水彩晕染，表示错误状态"; fi ;;
        *) if [ "$mode" = dark ]; then glow="水彩只在边框外缘极少量出现（一点淡淡的青绿色）"; else glow="水彩只在边框外缘极少量出现（一点淡淡的青绿色）"; fi ;;
      esac
      printf '%s生成一个横向适配的%s输入区表面素材，不是图标、不是插画。画面只包含一个扁长的圆角矩形输入框：边框内部是平整的%s，框内完全留空；一条细而清楚的%s构成边界，四角圆润但略有自然差异；%s。%s。输入框完整、不裁切，视觉安静，不要厚重撕纸、纸纹、贴纸白边、阴影或立体效果；输入框以外的四周保持透明。%s%s' \
        "$head" "$( [ "$mode" = dark ] && echo 深色模式 || echo 浅色 )" "$fill" "$line" "$glow" "$SURFACE_REF" "$retry" "$SURFACE_TAIL" ;;
    button_primary|button_primary_dark|button_secondary|button_secondary_dark|button_danger|button_danger_dark)
      local desc
      case "$id" in
        button_primary) desc="画面只有一块扁长的圆角水蓝色水彩面：像一笔横向刷开的透明水彩，边缘柔软、透明且略有不规则，四角圆润，颜色轻薄均匀、可有极少量深浅叠色，中央完全留空" ;;
        button_primary_dark) desc="画面只有一块扁长的圆角水蓝色水彩面：像一笔横向刷开的较深、较饱满的透明水彩（在深墨蓝灰的深色界面上仍然清楚），边缘柔软、透明且略有不规则，四角圆润，中央完全留空" ;;
        button_secondary) desc="画面只有一个扁长的圆角矩形轮廓：一条细而清楚的深灰黑手绘墨线勾出圆角边界，线内只铺一层极淡、近乎透明的暖白色水彩，并在左下角带一小片很淡的青绿色水彩，中央完全留空" ;;
        button_secondary_dark) desc="画面只有一个扁长的圆角矩形轮廓：一条细而清楚的米白色浅手绘线勾出圆角边界（在深墨蓝灰的深色界面上清楚可见），线内保持透明，只在左下角带一小片很淡的青绿色水彩，中央完全留空" ;;
        button_danger) desc="画面只有一块扁长的圆角珊瑚红色水彩面：像一笔横向刷开的透明水彩，边缘柔软、透明且略有不规则，四角圆润，颜色轻薄均匀、可有极少量深浅叠色，中央完全留空" ;;
        button_danger_dark) desc="画面只有一块扁长的圆角珊瑚红色水彩面：像一笔横向刷开的较深、较饱满的透明水彩（在深墨蓝灰的深色界面上仍然清楚），边缘柔软、透明且略有不规则，四角圆润，中央完全留空" ;;
      esac
      printf '%s生成一个横向的%s按钮表面素材，不是图标、不是插画、不含任何文字。%s；不要实心矩形、不要渐变光晕、不要立体高光。%s。水彩面完整、不裁切，四周只保留极少量透明空间。%s%s' \
        "$head" "$( [ "$mode" = dark ] && echo 深色模式 || echo 浅色 )" "$desc" "$SURFACE_REF" "$retry" "$SURFACE_TAIL" ;;
    divider_dark)
      printf '%s生成一条横向界面分隔线素材，用于深色模式下的卡片、菜单或设置分区，不是图标。主体是一条细长、轻微自然起伏的米白色浅手绘线（在深墨蓝灰的深色界面上清楚可见），不能完全机械笔直，也不能夸张波浪；线条中段可有很小的间断和笔触变化。只在中段下方叠一小片明亮的嫩叶绿透明水彩，在右侧端点附近叠一点暖黄和杏粉透明水彩，彩色面积极小，其余部分保持浅色线条和透明留白，不能形成彩虹渐变条。%s。线条与点缀完整、不裁切，高度较低，透明背景，无纸张、无阴影、无贴纸白边。不要文字、字母、数字、Logo、水印、动物、人物、场景、边框、图标或其他装饰。%s' "$head" "$SURFACE_REF" "$retry" ;;
    accent_green|accent_yellow|accent_pink|accent_purple)
      local c1 c2
      case "$id" in
        accent_green) c1="嫩叶绿"; c2="青绿" ;;
        accent_yellow) c1="暖黄"; c2="杏色" ;;
        accent_pink) c1="玫瑰粉"; c2="淡紫" ;;
        accent_purple) c1="淡紫"; c2="玫粉" ;;
      esac
      printf '%s生成一个用于选中标签或导航下划线的横向水彩笔触素材，不是图标、不是按钮。画面只有一条从左到右的轻薄%s水彩笔触，可有极少量的%s叠色，%s必须清楚可见，不能使用蓝色；长度充分、高度较低，中央略厚、两端自然收细，边缘透明且略有不规则，不能变成实心矩形或渐变条。%s。笔触完整、不裁切，四周保留透明空间。透明背景，无纸张、无阴影、无贴纸白边。不要文字、字母、数字、Logo、水印、动物、人物、场景、边框或其他装饰。%s' \
        "$head" "$c1" "$c2" "$c1" "$SURFACE_REF" "$retry" ;;
    loading)
      printf '%s生成一个加载指示素材，不是图标。画面只有一个由三段互不相连的水彩笔触围成的圆环，三段依次是水蓝色、嫩叶绿和暖黄色，笔触轻薄、边缘透明且略有不规则，圆环中心完全透明；不要箭头、不要实心圆点。%s。圆环完整、不裁切，居中，四周保留透明空间。透明背景，无纸张、无阴影、无贴纸白边。不要文字、字母、数字、Logo、水印、动物、人物、场景、边框或其他装饰。%s' \
        "$head" "$SURFACE_REF" "$retry" ;;
    # 已确认样张对应的浅色表面在序号 2 及以后：沿用样张原文 + 重画补强
    frame_card)
      printf '%s生成一个可横向适配的卡片表面元素，不是图标、不是插画。画面只包含一个横向圆角矩形的轻盈手绘边框，中央完全透明并保持大面积空白，四角圆润但略有自然差异；一条细而清楚的深灰黑墨线构成主要边界，只在左上角和右下边缘叠少量透明水蓝色水彩，中央不要填色。%s。边框完整、不裁切，能作为白色阅读卡片的外缘，视觉安静，不要厚重撕纸、纸纹、贴纸白边、阴影或立体效果。透明背景。%s%s' "$head" "$SURFACE_REF" "$retry" "$SURFACE_TAIL" ;;
    frame_dialog)
      printf '%s生成一个横向对话框专用外框与标题分隔线素材，不是图标、不是插画。中央保留平整的暖白色不透明纸面，内部不能有任何文字或内容。外框采用轻微不规则的深灰黑手绘画线，圆角自然但不过度弯曲；标题区域下缘另有一条略细、略不完全平直的手绘分隔线，体现专门设计的对话框结构。只在左上角使用少量嫩叶绿透明水彩，在右上角使用少量暖黄透明水彩，在右下角使用少量杏粉透明水彩，其余边缘保持安静，不能全框铺满彩色，不能使用蓝色为主。%s。外框和分隔线完整、不裁切，轻薄、无厚纸纹、无阴影、无贴纸白边。透明背景。%s%s' "$head" "$SURFACE_REF" "$retry" "$SURFACE_TAIL" ;;
    divider)
      printf '%s生成一条横向界面分隔线素材，用于卡片、菜单或设置分区，不是图标。主体是一条细长、轻微自然起伏的深灰黑手绘墨线，不能完全机械笔直，也不能夸张波浪；线条中段可有很小的间断和笔触变化。只在中段下方叠一小片嫩叶绿透明水彩，在右侧端点附近叠一点暖黄和杏粉透明水彩，彩色面积极小，其余部分保持墨线和透明留白，不能形成彩虹渐变条。%s。线条与点缀完整、不裁切，高度较低，透明背景，无纸张、无阴影、无贴纸白边。不要文字、字母、数字、Logo、水印、动物、人物、场景、边框、图标或其他装饰。%s' "$head" "$SURFACE_REF" "$retry" ;;
    accent_blue)
      printf '%s生成一个用于选中标签或导航下划线的横向水彩笔触素材，不是图标、不是按钮。画面只有一条从左到右的轻薄水蓝色水彩笔触，长度充分、高度较低，中央略厚、两端自然收细，边缘透明且略有不规则，可有极少量的深浅叠色，不能变成实心矩形或渐变条。%s。笔触完整、不裁切，四周保留透明空间。透明背景，无纸张、无阴影、无贴纸白边。不要文字、字母、数字、Logo、水印、动物、人物、场景、边框或其他装饰。%s' "$head" "$SURFACE_REF" "$retry" ;;
    *) echo "没有这个表面素材: $id" >&2; return 1 ;;
  esac
}

# 深色表面里哪些带米白浅线条（外框 / 分隔线 / 次按钮轮廓）；水彩面按钮没有线条。
dark_has_light_lines() {
  case "$1" in
    frame_*_dark|divider_dark|button_secondary_dark) return 0 ;;
    *) return 1 ;;
  esac
}
