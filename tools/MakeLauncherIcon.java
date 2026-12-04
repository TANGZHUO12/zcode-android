import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import javax.imageio.ImageIO;

/**
 * 用 ZCode 官方图标（upstream/ZCode/public/logo/icons/1024x1024.png）生成安卓自适应图标的前景层。
 * 前景画布 108dp，图标缩到 58% 居中，留在自适应图标的安全区内；背景层用图标本身的黑色。
 *
 * 用法：java tools/MakeLauncherIcon.java <官方图标.png> <res 目录>
 */
public class MakeLauncherIcon {
    public static void main(String[] args) throws Exception {
        BufferedImage logo = ImageIO.read(new File(args[0]));
        Path res = Paths.get(args[1]);
        int[] sizes = {108, 162, 216, 324, 432};
        String[] densities = {"mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"};
        for (int i = 0; i < sizes.length; i++) {
            int size = sizes[i];
            int logoSize = (int) Math.round(size * 0.58);
            Path dir = res.resolve("mipmap-" + densities[i]);
            Files.createDirectories(dir);
            BufferedImage foreground = new BufferedImage(size, size, BufferedImage.TYPE_INT_ARGB);
            Graphics2D g = foreground.createGraphics();
            g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC);
            g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
            int offset = (size - logoSize) / 2;
            g.drawImage(logo, offset, offset, logoSize, logoSize, null);
            g.dispose();
            ImageIO.write(foreground, "png", dir.resolve("ic_launcher_foreground.png").toFile());
        }
        // 图标左上角的颜色就是它的背景色，供自适应图标的背景层使用。
        int rgb = logo.getRGB(4, 4) & 0xFFFFFF;
        System.out.printf("icon background: #%06X%n", rgb);
    }
}
