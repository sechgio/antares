using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public sealed class CuaForm : Form
{
    [DllImport("user32.dll")]
    private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

    [DllImport("user32.dll")]
    private static extern uint GetDpiForWindow(IntPtr hwnd);

    protected override bool ShowWithoutActivation { get { return true; } }
    private readonly string file;
    private TextBox field;

    private CuaForm(string folder, string token, string name, int x, int y)
    {
        Text = token + "-" + name;
        StartPosition = FormStartPosition.Manual;
        SetBounds(x, y, 320, 120);
        file = Path.Combine(folder, name + ".txt");
        File.WriteAllText(file, name == "A" ? "intacto" : "");
        LoadField();
        Show();
    }

    private void LoadField()
    {
        if (field != null) field.Dispose();
        field = new TextBox {
            Name = "campo", AccessibleName = "Campo de prueba",
            Width = 260, Top = 20, Left = 20, Text = File.ReadAllText(file)
        };
        field.TextChanged += delegate {
            if (ContainsFocus) File.WriteAllText(file + ".focused", "1");
            File.WriteAllText(file, field.Text);
        };
        Controls.Add(field);
    }

    public static void Run(string folder, string token, int index)
    {
        if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
            throw new InvalidOperationException("Per-monitor DPI unavailable");
        var monitor = Screen.AllScreens[index];
        Rectangle area = monitor.WorkingArea;
        using (var a = new CuaForm(folder, token, "A", area.Left + 10, area.Top + 10))
        using (var b = new CuaForm(folder, token, "B", area.Left + 10, area.Top + 150))
        using (var timer = new Timer { Interval = 50 })
        {
            uint dpi = GetDpiForWindow(b.Handle);
            if (dpi == 0 || dpi != GetDpiForWindow(a.Handle) ||
                !Screen.FromHandle(a.Handle).Equals(monitor) || !Screen.FromHandle(b.Handle).Equals(monitor))
                throw new InvalidOperationException("Unexpected monitor");
            Console.WriteLine("{0} {1} {2} {3} {4} {5} {6}", Screen.AllScreens.Length,
                monitor.Bounds.Width, monitor.Bounds.Height, dpi, a.Handle, b.Handle, b.field.Handle);
            timer.Tick += delegate {
                if (!File.Exists(Path.Combine(folder, "recreate"))) return;
                timer.Stop();
                b.LoadField();
                Console.WriteLine(b.field.Handle.ToInt64());
            };
            timer.Start();
            Application.Run(b);
        }
    }
}
