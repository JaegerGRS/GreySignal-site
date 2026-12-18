// Makes an .ico (PNG-compressed sizes) from a PNG logo. Usage: make-icon.exe in.png out.ico
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

static class MakeIcon
{
    static int Main(string[] a)
    {
        int[] sizes = { 16, 32, 48, 64, 128, 256 };
        using (var src = new Bitmap(a[0]))
        using (var ms = new MemoryStream())
        using (var w = new BinaryWriter(ms))
        {
            var pngs = new byte[sizes.Length][];
            for (int i = 0; i < sizes.Length; i++)
            {
                int s = sizes[i];
                using (var bmp = new Bitmap(s, s, PixelFormat.Format32bppArgb))
                using (var g = Graphics.FromImage(bmp))
                {
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.SmoothingMode = SmoothingMode.HighQuality; g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    float k = Math.Min((float)s / src.Width, (float)s / src.Height);
                    float tw = src.Width * k, th = src.Height * k;
                    g.DrawImage(src, (s - tw) / 2, (s - th) / 2, tw, th);
                    using (var p = new MemoryStream()) { bmp.Save(p, ImageFormat.Png); pngs[i] = p.ToArray(); }
                }
            }
            w.Write((short)0); w.Write((short)1); w.Write((short)sizes.Length);
            int offset = 6 + 16 * sizes.Length;
            for (int i = 0; i < sizes.Length; i++)
            {
                w.Write((byte)(sizes[i] == 256 ? 0 : sizes[i])); w.Write((byte)(sizes[i] == 256 ? 0 : sizes[i]));
                w.Write((byte)0); w.Write((byte)0); w.Write((short)1); w.Write((short)32); w.Write(pngs[i].Length); w.Write(offset);
                offset += pngs[i].Length;
            }
            foreach (var p in pngs) w.Write(p);
            File.WriteAllBytes(a[1], ms.ToArray());
        }
        return 0;
    }
}
