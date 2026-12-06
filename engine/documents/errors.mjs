// 给模型看的报错。文档工具自己抛的错本来就是中文；路径越界时抛出来的是护栏的英文说明
// （EACCES: denied by the file access scope …），这里换成同一意思的中文，和 git 工具、命令那边的说法一致。
export function readErrorText(error) {
  const message = error && error.message ? String(error.message) : String(error);
  if (error && error.code === "EACCES" && /file access scope/i.test(message)) {
    return "这个文件不在允许访问的范围内（只能读 App 自己的目录和 Download 文件夹里的文件）。要读别的地方，告诉用户你想读哪个路径、为什么要，由用户决定要不要到「设置 → 权限 → 文件访问范围」里调整。";
  }
  return message;
}
