# 外置 ffmpeg 常用命令模板与实测参考

> 本参考文件配合 `SKILL.md` 使用，所有模板均基于真机实测通过的 FFmpeg 9.1（GPL）能力编写。

## 一、常用安全命令模板（工作区里先写 `.zcode/artifacts/ffmpeg/*.part.*`，成功再 `mv`）

先在当前工作区建好输出目录：`mkdir -p .zcode/artifacts/ffmpeg`。不要用模型 shell 的 `$TMPDIR` 交接（App 缓存、外置工具没权限）；所有输入、中间文件、输出都放当前工作区。

### 1. 无损快剪 / 换封装（`-c copy`，秒级、极低内存）

```bash
# 从第 10 秒无损剪 30 秒
ffmpeg -hide_banner -y -ss 00:00:10 -t 30 -i input.mp4 -c copy .zcode/artifacts/ffmpeg/cut.part.mp4 \
  && mv .zcode/artifacts/ffmpeg/cut.part.mp4 cut.mp4

# MKV 无损换封装为 MP4（前提是音视频编码兼容 MP4，如 H.264 + AAC）
ffmpeg -hide_banner -y -i input.mkv -c copy .zcode/artifacts/ffmpeg/remux.part.mp4 \
  && mv .zcode/artifacts/ffmpeg/remux.part.mp4 output.mp4
```

### 2. 输出 MP3 / 变速不变调 / 高质量重采样 / 响度归一

```bash
# 提取并转成 192k MP3
ffmpeg -hide_banner -y -i input.mp4 -vn -c:a libmp3lame -b:a 192k .zcode/artifacts/ffmpeg/out.part.mp3 \
  && mv .zcode/artifacts/ffmpeg/out.part.mp3 out.mp3

# 1.5 倍速不变调 + soxr 高质量重采样
ffmpeg -hide_banner -y -i input.mp3 -af "atempo=1.5,aresample=resampler=soxr" \
  -c:a libmp3lame -b:a 192k .zcode/artifacts/ffmpeg/fast.part.mp3 \
  && mv .zcode/artifacts/ffmpeg/fast.part.mp3 fast_1_5x.mp3

# EBU R128 响度归一（单遍常用参数）
ffmpeg -hide_banner -y -i input.m4a -af "loudnorm=I=-16:TP=-1.5:LRA=11" \
  -c:a aac -b:a 192k .zcode/artifacts/ffmpeg/norm.part.m4a \
  && mv .zcode/artifacts/ffmpeg/norm.part.m4a norm.m4a
```

### 3. 给 MP4 封装软字幕轨（`mov_text`）

```bash
ffmpeg -hide_banner -y -i video.mp4 -i sub.srt \
  -c copy -c:s mov_text -metadata:s:s:0 language=chi \
  .zcode/artifacts/ffmpeg/softsub.part.mp4 \
  && mv .zcode/artifacts/ffmpeg/softsub.part.mp4 softsub.mp4
```

### 4. 高质量 GIF（调色板两步法）

```bash
ffmpeg -hide_banner -y -ss 0 -t 5 -i input.mp4 \
  -vf "fps=10,scale=480:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" \
  -threads 2 .zcode/artifacts/ffmpeg/out.part.gif \
  && mv .zcode/artifacts/ffmpeg/out.part.gif out.gif
```

### 5. 4K 受控软编（降低帧缓冲峰值，仍需先向用户预警内存与耗时）

```bash
ffmpeg -hide_banner -y -i input_4k.mp4 \
  -c:v libx264 -preset veryfast -crf 24 -x264-params rc-lookahead=10 \
  -threads 2 -filter_threads 1 -c:a copy \
  .zcode/artifacts/ffmpeg/out_4k.part.mp4 \
  && mv .zcode/artifacts/ffmpeg/out_4k.part.mp4 out_4k.mp4
```

### 6. 无 `ffprobe` 时查看轨道编码细节

```bash
# ffmpeg 不给输出文件会返回非 0，属正常现象；只读轨道摘要信息
ffmpeg -hide_banner -i input.mp4 2>&1 | grep -E "Duration:|Stream #"
```

## 二、真机实测耗时与峰值内存参考（Android 16）

| 任务 | 参数 | 墙钟耗时 | 峰值内存（`VmHWM`） |
|---|---|---:|---:|
| 720p 5s 30fps 软编 | `libx264 -preset fast` + `aac` | 1.41 s（3.53x） | — |
| `-c copy` 2s 无损剪辑 | `-c copy` | < 0.01 s（231x） | 极低 |
| 5s 音频转 MP3 | `libmp3lame -b:a 192k` | 0.04 s（122x） | 极低 |
| 1.5x `atempo` + `soxr` | `libmp3lame -b:a 192k` | 0.06 s（52.1x） | 极低 |
| 调色板 GIF（20 帧） | `fps=10,scale=320:-1` | 0.25 s（7.75x） | 低 |
| 1080p 5s 30fps 软编 | `libx264 -preset fast -threads 2` | **4.73 s**（1.17x） | **360.9 MB** |
| 4K 3s 24fps 软编 | `libx264 -preset fast -threads 2` | **9.03 s**（0.352x） | **1,280.0 MB（1.25 GB）** |
