// 给模型看的报错。文档工具自己抛的错本来就是中文；路径越界时抛出来的是护栏的英文说明
// （EACCES: denied by the file access scope …），这里换成同一意思的中文，和 git 工具、命令那边的说法一致。
// [verb]：这个工具是想「读」还是想「改」这个文件（xlsx_calc_write 是改），只影响那句话里的用词。
export function documentEditErrorAction(error) {
  if (error && error.committed === true) {
    const target = typeof error.outputPath === "string" && error.outputPath ? `，产物在 ${error.outputPath}` : "";
    return `审阅编辑产物已发布，但发布后复核失败（源文件未改动，不要按“未发布”盲目重试${target}）`;
  }
  return "审阅编辑失败（未发布半成品，原文件未改动）";
}

export function readErrorText(error, verb = "读") {
  const message = error && error.message ? String(error.message) : String(error);
  if (error && error.code === "EACCES" && /file access scope/i.test(message)) {
    return `这个文件不在允许访问的范围内（只能${verb} App 自己的目录和 Download 文件夹里的文件）。要${verb}别的地方，告诉用户你想${verb}哪个路径、为什么要，由用户决定要不要到「设置 → 权限 → 文件访问范围」里调整。`;
  }
  return message;
}
