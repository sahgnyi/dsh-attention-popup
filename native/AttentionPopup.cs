using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Threading;

namespace AttentionPopup
{
    internal static class NativeMethods
    {
        [StructLayout(LayoutKind.Sequential)]
        public struct POINT
        {
            public int X;
            public int Y;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetClassName(IntPtr hWnd, StringBuilder name, int maxCount);

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int command);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool BringWindowToTop(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool AttachThreadInput(uint attach, uint attachTo, bool enable);

        [DllImport("kernel32.dll")]
        public static extern uint GetCurrentThreadId();

        [DllImport("user32.dll")]
        public static extern IntPtr MonitorFromPoint(POINT point, uint flags);

        [DllImport("Shcore.dll")]
        public static extern int GetDpiForMonitor(IntPtr monitor, int dpiType, out uint dpiX, out uint dpiY);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll")]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

        [DllImport("user32.dll")]
        public static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint processId);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        public static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder exeName, ref uint size);

        [DllImport("kernel32.dll")]
        public static extern bool CloseHandle(IntPtr handle);
    }

    internal sealed class PopupOption
    {
        public string Id = "";
        public string Label = "";
        public string Description = "";
    }

    internal sealed class PopupQuestion
    {
        public string Id = "";
        public string Prompt = "";
        public string Header = "";
        public string Detail = "";
        public bool Multi;
        public List<PopupOption> Options = new List<PopupOption>();
    }

    internal sealed class PopupAction
    {
        public string Id = "";
        public string Label = "";
        public string Style = "secondary";
    }

    internal sealed class PopupItem
    {
        public string Key = "";
        public string Version = "";
        public string Kind = "";
        public string Eyebrow = "";
        public string Title = "";
        public string Message = "";
        public string Badge = "";
        public string Mode = "actions";
        public string SubmitLabel = "提交";
        public string Error = "";
        public List<PopupAction> Actions = new List<PopupAction>();
        public List<PopupQuestion> Questions = new List<PopupQuestion>();
    }

    internal sealed class PopupState
    {
        public bool Suppressed;
        public bool CanOpen;
        public List<PopupItem> Items = new List<PopupItem>();
    }

    internal static class Program
    {
        private const uint ProcessQueryLimitedInformation = 0x1000;
        private static readonly object OutputLock = new object();
        private static StreamWriter output;
        public static bool Debug;

        [STAThread]
        private static void Main(string[] args)
        {
            string target = "";
            bool ignoreFocus = false;
            bool debug = false;
            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i];
                if (arg == "--target" && i + 1 < args.Length) target = args[++i];
                else if (arg == "--ignore-focus") ignoreFocus = true;
                else if (arg == "--debug") debug = true;
            }
            Debug = debug;

            try { NativeMethods.SetProcessDpiAwarenessContext(new IntPtr(-4)); }
            catch { }
            try { Console.OutputEncoding = new UTF8Encoding(false); }
            catch { }

            output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            output.AutoFlush = true;

            Application app = new Application();
            app.ShutdownMode = ShutdownMode.OnExplicitShutdown;
            ReminderWindow window = new ReminderWindow(target, ignoreFocus, app);
            window.InitializeHandle();
            SendJson("{\"type\":\"ready\"}");

            Thread reader = new Thread(delegate() { ReadLoop(window); });
            reader.IsBackground = true;
            reader.Name = "attention-popup-stdin";
            reader.Start();

            app.Run();
        }

        private static void ReadLoop(ReminderWindow window)
        {
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = 1024 * 1024;
            try
            {
                using (StreamReader input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)))
                {
                    while (true)
                    {
                        string line = input.ReadLine();
                        if (line == null) break;
                        if (line.Length == 0) continue;
                        try
                        {
                            object parsed = serializer.DeserializeObject(line);
                            Dictionary<string, object> root = parsed as Dictionary<string, object>;
                            if (root == null) continue;
                            if (Text(root, "type") != "state") continue;
                            window.PostState(ParseState(root));
                        }
                        catch
                        {
                        }
                    }
                }
            }
            catch
            {
            }
            finally
            {
                window.PostParentClosed();
            }
        }

        private static PopupState ParseState(Dictionary<string, object> root)
        {
            PopupState state = new PopupState();
            state.Suppressed = Boolean(root, "suppressed");
            state.CanOpen = Boolean(root, "canOpen");
            List<object> rawItems = List(root, "items");
            for (int i = 0; i < rawItems.Count && state.Items.Count < 24; i++)
            {
                Dictionary<string, object> rawItem = rawItems[i] as Dictionary<string, object>;
                if (rawItem == null) continue;
                PopupItem item = new PopupItem();
                item.Key = Cut(Text(rawItem, "key"), 200);
                if (item.Key.Length == 0) continue;
                item.Version = Cut(Text(rawItem, "version"), 64);
                item.Kind = Cut(Text(rawItem, "kind"), 20);
                item.Eyebrow = Cut(Text(rawItem, "eyebrow"), 60);
                item.Title = Cut(Text(rawItem, "title"), 260);
                item.Message = Cut(Text(rawItem, "message"), 1400);
                item.Badge = Cut(Text(rawItem, "badge"), 60);
                item.Mode = Text(rawItem, "mode") == "form" ? "form" : "actions";
                item.SubmitLabel = Cut(Text(rawItem, "submitLabel"), 24);
                if (item.SubmitLabel.Length == 0) item.SubmitLabel = "提交";
                item.Error = Cut(Text(rawItem, "error"), 240);
                if (item.Title.Length == 0) continue;

                List<object> rawActions = List(rawItem, "actions");
                for (int a = 0; a < rawActions.Count && item.Actions.Count < 6; a++)
                {
                    Dictionary<string, object> rawAction = rawActions[a] as Dictionary<string, object>;
                    if (rawAction == null) continue;
                    PopupAction action = new PopupAction();
                    action.Id = Cut(Text(rawAction, "id"), 80);
                    action.Label = Cut(Text(rawAction, "label"), 100);
                    action.Style = Text(rawAction, "style") == "primary" ? "primary" : "secondary";
                    if (action.Id.Length > 0 && action.Label.Length > 0) item.Actions.Add(action);
                }

                List<object> rawQuestions = List(rawItem, "questions");
                for (int q = 0; q < rawQuestions.Count && item.Questions.Count < 12; q++)
                {
                    Dictionary<string, object> rawQuestion = rawQuestions[q] as Dictionary<string, object>;
                    if (rawQuestion == null) continue;
                    PopupQuestion question = new PopupQuestion();
                    question.Id = Cut(Text(rawQuestion, "id"), 80);
                    question.Prompt = Cut(Text(rawQuestion, "prompt"), 600);
                    question.Header = Cut(Text(rawQuestion, "header"), 80);
                    question.Detail = Cut(Text(rawQuestion, "detail"), 1000);
                    question.Multi = Boolean(rawQuestion, "multi");
                    if (question.Id.Length == 0 || question.Prompt.Length == 0) continue;
                    List<object> rawOptions = List(rawQuestion, "options");
                    for (int o = 0; o < rawOptions.Count && question.Options.Count < 12; o++)
                    {
                        Dictionary<string, object> rawOption = rawOptions[o] as Dictionary<string, object>;
                        if (rawOption == null) continue;
                        PopupOption option = new PopupOption();
                        option.Id = Cut(Text(rawOption, "id"), 40);
                        option.Label = Cut(Text(rawOption, "label"), 180);
                        option.Description = Cut(Text(rawOption, "description"), 260);
                        if (option.Id.Length > 0 && option.Label.Length > 0) question.Options.Add(option);
                    }
                    item.Questions.Add(question);
                }
                if (item.Mode == "form" && item.Questions.Count == 0) continue;
                if (item.Mode == "actions" && item.Actions.Count == 0) continue;
                state.Items.Add(item);
            }
            return state;
        }

        private static string Text(Dictionary<string, object> dictionary, string key)
        {
            object value;
            if (!dictionary.TryGetValue(key, out value) || value == null) return "";
            return value as string ?? "";
        }

        private static bool Boolean(Dictionary<string, object> dictionary, string key)
        {
            object value;
            return dictionary.TryGetValue(key, out value) && value is bool && (bool)value;
        }

        private static List<object> List(Dictionary<string, object> dictionary, string key)
        {
            object value;
            if (!dictionary.TryGetValue(key, out value) || value == null) return new List<object>();
            object[] array = value as object[];
            if (array != null) return new List<object>(array);
            System.Collections.ArrayList list = value as System.Collections.ArrayList;
            if (list != null) return new List<object>(list.ToArray());
            return new List<object>();
        }

        private static string Cut(string value, int max)
        {
            if (String.IsNullOrEmpty(value)) return "";
            return value.Length <= max ? value : value.Substring(0, max);
        }

        public static void SendJson(string json)
        {
            lock (OutputLock)
            {
                try
                {
                    if (output != null)
                    {
                        output.WriteLine(json);
                        output.Flush();
                    }
                }
                catch
                {
                }
            }
        }

        public static void EmitVisibility(bool visible, string reason)
        {
            if (!Debug) return;
            SendJson("{\"type\":\"visibility\",\"visible\":" + (visible ? "true" : "false") + ",\"reason\":\"" + reason + "\"}");
        }

        private static string WindowProcessPath(IntPtr window)
        {
            uint processId;
            NativeMethods.GetWindowThreadProcessId(window, out processId);
            if (processId == 0) return null;
            IntPtr process = NativeMethods.OpenProcess(ProcessQueryLimitedInformation, false, processId);
            if (process == IntPtr.Zero) return null;
            try
            {
                StringBuilder name = new StringBuilder(1024);
                uint size = (uint)name.Capacity;
                if (!NativeMethods.QueryFullProcessImageName(process, 0, name, ref size)) return null;
                try { return Path.GetFullPath(name.ToString()); }
                catch { return null; }
            }
            finally
            {
                NativeMethods.CloseHandle(process);
            }
        }

        public static bool IsTargetForeground(string targetPath, bool ignoreFocus)
        {
            if (ignoreFocus || String.IsNullOrEmpty(targetPath)) return false;
            IntPtr foreground = NativeMethods.GetForegroundWindow();
            if (foreground == IntPtr.Zero) return false;
            string foregroundPath = WindowProcessPath(foreground);
            if (foregroundPath == null) return false;
            if (!string.Equals(foregroundPath, targetPath, StringComparison.OrdinalIgnoreCase)) return false;
            string fileName = Path.GetFileName(foregroundPath);
            if (string.Equals(fileName, "electron.exe", StringComparison.OrdinalIgnoreCase))
            {
                StringBuilder title = new StringBuilder(512);
                NativeMethods.GetWindowText(foreground, title, title.Capacity);
                return title.ToString().IndexOf("DeepSeek", StringComparison.OrdinalIgnoreCase) >= 0;
            }
            return true;
        }

        public static bool TryActivateTarget(string targetPath)
        {
            if (String.IsNullOrEmpty(targetPath)) return false;
            IntPtr found = IntPtr.Zero;
            int bestScore = 3;
            NativeMethods.EnumWindows(delegate(IntPtr window, IntPtr lParam)
            {
                string path = WindowProcessPath(window);
                if (path == null || !string.Equals(path, targetPath, StringComparison.OrdinalIgnoreCase)) return true;
                StringBuilder titleBuilder = new StringBuilder(512);
                NativeMethods.GetWindowText(window, titleBuilder, titleBuilder.Capacity);
                string title = titleBuilder.ToString();
                if (title.Length == 0) return true;
                StringBuilder classBuilder = new StringBuilder(256);
                NativeMethods.GetClassName(window, classBuilder, classBuilder.Capacity);
                string className = classBuilder.ToString();
                int score = 0;
                if (string.Equals(className, "Chrome_WidgetWin_1", StringComparison.OrdinalIgnoreCase)) score += 4;
                if (title.IndexOf("DeepSeek", StringComparison.OrdinalIgnoreCase) >= 0) score += 4;
                if (NativeMethods.IsWindowVisible(window)) score += 2;
                if (score > bestScore)
                {
                    bestScore = score;
                    found = window;
                }
                return true;
            }, IntPtr.Zero);
            if (found == IntPtr.Zero) return false;

            if (NativeMethods.IsIconic(found)) NativeMethods.ShowWindow(found, 9);
            else NativeMethods.ShowWindow(found, 5);
            NativeMethods.BringWindowToTop(found);
            NativeMethods.SetForegroundWindow(found);
            if (NativeMethods.GetForegroundWindow() == found) return true;

            IntPtr currentForeground = NativeMethods.GetForegroundWindow();
            uint ignored = 0;
            uint foregroundThread = currentForeground == IntPtr.Zero ? 0 : NativeMethods.GetWindowThreadProcessId(currentForeground, out ignored);
            uint currentThread = NativeMethods.GetCurrentThreadId();
            bool attached = foregroundThread != 0 && foregroundThread != currentThread
                && NativeMethods.AttachThreadInput(currentThread, foregroundThread, true);
            try
            {
                NativeMethods.BringWindowToTop(found);
                NativeMethods.SetForegroundWindow(found);
            }
            finally
            {
                if (attached) NativeMethods.AttachThreadInput(currentThread, foregroundThread, false);
            }
            return NativeMethods.GetForegroundWindow() == found;
        }

        public static float GetScaleForPoint(int x, int y)
        {
            try
            {
                NativeMethods.POINT point = new NativeMethods.POINT();
                point.X = x;
                point.Y = y;
                IntPtr monitor = NativeMethods.MonitorFromPoint(point, 2);
                if (monitor != IntPtr.Zero)
                {
                    uint dpiX;
                    uint dpiY;
                    if (NativeMethods.GetDpiForMonitor(monitor, 0, out dpiX, out dpiY) == 0 && dpiX > 0) return dpiX / 96f;
                }
            }
            catch
            {
            }
            return 1f;
        }
    }

    internal sealed class QuestionUiState
    {
        public HashSet<string> Selected = new HashSet<string>();
        public string Custom = "";
        public bool CustomVisible;
    }

    internal sealed class ItemUiState
    {
        public string Key = "";
        public string Version = "";
        public List<QuestionUiState> Questions = new List<QuestionUiState>();
        public int Step;
        public bool Busy;
        public string Error = "";
        public string ServerError = "";
    }

    internal sealed class OptionRowUi
    {
        public Border Row;
        public System.Windows.Shapes.Ellipse Ring;
        public System.Windows.Shapes.Ellipse Dot;
        public Border Check;
        public TextBlock Glyph;
        public PopupOption Option;
        public bool Multi;
    }

    internal sealed class ReminderWindow : Window
    {
        private static readonly SolidColorBrush CardBrush = Solid(247, 247, 248);
        private static readonly SolidColorBrush WhiteBrush = Solid(255, 255, 255);
        private static readonly SolidColorBrush InkBrush = Solid(29, 29, 31);
        private static readonly SolidColorBrush InkHoverBrush = Solid(58, 58, 60);
        private static readonly SolidColorBrush GrayBrush = Solid(110, 110, 115);
        private static readonly SolidColorBrush MutedBrush = Solid(134, 134, 139);
        private static readonly SolidColorBrush HairlineBrush = Solid(216, 216, 221);
        private static readonly SolidColorBrush HoverBrush = Solid(236, 236, 239);
        private static readonly SolidColorBrush SoftBrush = Solid(238, 238, 241);
        private static readonly SolidColorBrush ErrorBrush = Solid(236, 236, 239);
        private const double OuterMargin = 30.0;
        private const double CardWidth = 440.0;

        private readonly string targetPath;
        private readonly bool ignoreFocus;
        private readonly Application app;
        private readonly FontFamily fontFamily;

        private Border card;
        private ScrollViewer bodyScroll;
        private StackPanel body;
        private TextBlock scrollHint;
        private Border errorBar;
        private TextBlock errorText;
        private StackPanel footerLeft;
        private StackPanel footerRight;
        private Border prevButton;
        private Border nextButton;
        private Border closeButton;
        private TextBlock indexText;

        private PopupState state = new PopupState();
        private List<ItemUiState> uiStates = new List<ItemUiState>();
        private int index;
        private bool suppressed;
        private bool canOpen;
        private DateTime openGraceUntil = DateTime.MinValue;
        private bool shuttingDown;
        private bool needsRebuild = true;
        private bool positionQueued;
        private bool scrollToBottomPending;
        private IntPtr hwnd;
        private DispatcherTimer focusTimer;
        private double savedScrollOffset;
        private string renderedKeyStep = "";

        private Border primaryButton;
        private TextBlock primaryLabel;
        private bool primaryIsForm;
        private bool primaryActionEnabled;
        private List<OptionRowUi> optionRows = new List<OptionRowUi>();
        private TextBox customTextBox;
        private TextBlock customHint;
        private Border customBorder;
        private PopupQuestion currentQuestion;
        private QuestionUiState currentQuestionState;
        private ItemUiState currentItemState;
        private PopupItem currentItem;
        public ReminderWindow(string rawTarget, bool ignoreFocus, Application app)
        {
            this.targetPath = NormalizePath(rawTarget);
            this.ignoreFocus = ignoreFocus;
            this.app = app;
            fontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI Variable Text, Segoe UI");

            Title = "DeepSeek Harness";
            Width = CardWidth + OuterMargin * 2;
            SizeToContent = SizeToContent.Height;
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = System.Windows.Media.Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize;
            ShowInTaskbar = false;
            ShowActivated = false;
            Topmost = true;
            WindowStartupLocation = WindowStartupLocation.Manual;
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Display);
            FontFamily = fontFamily;

            BuildChrome();
            Closing += OnWindowClosing;
            SizeChanged += delegate
            {
                if (IsVisible) QueuePosition();
                UpdateScrollHintSoon();
            };
            PreviewMouseWheel += OnPreviewMouseWheel;
            PreviewMouseLeftButtonDown += delegate(object sender, MouseButtonEventArgs e)
            {
                if (!IsActive)
                {
                    try { Activate(); }
                    catch { }
                }
                if (customTextBox != null && currentItemState != null && !currentItemState.Busy)
                {
                    System.Windows.Point inBox = e.GetPosition(customTextBox);
                    bool insideBox = inBox.X >= 0 && inBox.Y >= 0 && inBox.X <= customTextBox.ActualWidth && inBox.Y <= customTextBox.ActualHeight;
                    if (insideBox)
                    {
                        TextBox target = customTextBox;
                        Dispatcher.BeginInvoke(new Action(delegate
                        {
                            try { target.Focus(); target.CaretIndex = target.Text.Length; target.BringIntoView(); }
                            catch { }
                        }), DispatcherPriority.Input);
                    }
                }
            };
        }

        private static SolidColorBrush Solid(byte r, byte g, byte b)
        {
            SolidColorBrush brush = new SolidColorBrush(Color.FromRgb(r, g, b));
            brush.Freeze();
            return brush;
        }

        public void InitializeHandle()
        {
            hwnd = new WindowInteropHelper(this).EnsureHandle();
            focusTimer = new DispatcherTimer(DispatcherPriority.Normal);
            focusTimer.Interval = TimeSpan.FromMilliseconds(250);
            focusTimer.Tick += delegate { EvaluateVisibility(); };
            focusTimer.Start();
        }

        public void PostState(PopupState nextState)
        {
            if (nextState == null) return;
            try
            {
                if (!shuttingDown)
                {
                    Dispatcher.BeginInvoke(new Action<PopupState>(ApplyState), DispatcherPriority.Normal, new object[] { nextState });
                }
            }
            catch
            {
            }
        }

        public void PostParentClosed()
        {
            try
            {
                Dispatcher.BeginInvoke(new Action(ShutdownFromParent), DispatcherPriority.Send);
            }
            catch
            {
                Environment.Exit(0);
            }
        }

        private void ShutdownFromParent()
        {
            if (shuttingDown) return;
            shuttingDown = true;
            if (focusTimer != null) focusTimer.Stop();
            if (IsVisible) Hide();
            try { app.Shutdown(); }
            catch { Environment.Exit(0); }
        }

        private void OnWindowClosing(object sender, CancelEventArgs e)
        {
            if (shuttingDown) return;
            e.Cancel = true;
            SendDismissAndHide();
        }

        private void BuildChrome()
        {
            Grid root = new Grid();
            root.Margin = new Thickness(OuterMargin);

            card = new Border();
            card.CornerRadius = new CornerRadius(22);
            card.Background = CardBrush;
            card.BorderBrush = HairlineBrush;
            card.BorderThickness = new Thickness(1);
            card.Padding = new Thickness(24, 20, 24, 20);
            DropShadowEffect shadow = new DropShadowEffect();
            shadow.Color = Colors.Black;
            shadow.Direction = 270;
            shadow.ShadowDepth = 5;
            shadow.BlurRadius = 24;
            shadow.Opacity = 0.24;
            shadow.RenderingBias = RenderingBias.Performance;
            card.Effect = shadow;

            StackPanel stack = new StackPanel();
            stack.Orientation = Orientation.Vertical;
            card.Child = stack;

            Grid header = new Grid();
            header.Margin = new Thickness(0, 0, 0, 14);
            header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            StackPanel headerLeft = new StackPanel();
            headerLeft.Orientation = Orientation.Horizontal;
            headerLeft.VerticalAlignment = VerticalAlignment.Center;
            System.Windows.Shapes.Ellipse dot = new System.Windows.Shapes.Ellipse();
            dot.Width = 7;
            dot.Height = 7;
            dot.Fill = InkBrush;
            dot.VerticalAlignment = VerticalAlignment.Center;
            dot.Margin = new Thickness(0, 0, 8, 0);
            headerLeft.Children.Add(dot);
            TextBlock caption = new TextBlock();
            caption.Text = "DeepSeek Harness";
            caption.FontSize = 12;
            caption.FontWeight = FontWeights.SemiBold;
            caption.Foreground = InkBrush;
            caption.VerticalAlignment = VerticalAlignment.Center;
            headerLeft.Children.Add(caption);
            header.Children.Add(headerLeft);

            StackPanel headerRight = new StackPanel();
            headerRight.Orientation = Orientation.Horizontal;
            headerRight.VerticalAlignment = VerticalAlignment.Center;
            prevButton = MakeIconButton("‹", 20, delegate { Navigate(-1); });
            prevButton.Margin = new Thickness(0, 0, 1, 0);
            nextButton = MakeIconButton("›", 20, delegate { Navigate(1); });
            indexText = new TextBlock();
            indexText.FontSize = 11.5;
            indexText.FontWeight = FontWeights.SemiBold;
            indexText.Foreground = GrayBrush;
            indexText.VerticalAlignment = VerticalAlignment.Center;
            indexText.Margin = new Thickness(4, 0, 4, 0);
            closeButton = MakeIconButton("×", 18, delegate { SendDismissAndHide(); });
            closeButton.Margin = new Thickness(6, 0, 0, 0);
            headerRight.Children.Add(prevButton);
            headerRight.Children.Add(indexText);
            headerRight.Children.Add(nextButton);
            headerRight.Children.Add(closeButton);
            Grid.SetColumn(headerRight, 1);
            header.Children.Add(headerRight);
            stack.Children.Add(header);

            bodyScroll = new ScrollViewer();
            bodyScroll.VerticalScrollBarVisibility = ScrollBarVisibility.Hidden;
            bodyScroll.HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled;
            bodyScroll.Focusable = false;
            bodyScroll.MaxHeight = 400;
            bodyScroll.ScrollChanged += delegate { UpdateScrollHint(); };
            body = new StackPanel();
            body.Orientation = Orientation.Vertical;
            bodyScroll.Content = body;
            stack.Children.Add(bodyScroll);

            scrollHint = new TextBlock();
            scrollHint.Text = "向下滚动查看更多";
            scrollHint.FontSize = 11;
            scrollHint.Foreground = MutedBrush;
            scrollHint.HorizontalAlignment = HorizontalAlignment.Center;
            scrollHint.Margin = new Thickness(0, 6, 0, 0);
            scrollHint.Visibility = Visibility.Collapsed;
            stack.Children.Add(scrollHint);

            errorBar = new Border();
            errorBar.CornerRadius = new CornerRadius(10);
            errorBar.Background = ErrorBrush;
            errorBar.Padding = new Thickness(12, 8, 12, 8);
            errorBar.Margin = new Thickness(0, 10, 0, 0);
            errorBar.Visibility = Visibility.Collapsed;
            errorText = new TextBlock();
            errorText.FontSize = 12;
            errorText.Foreground = InkBrush;
            errorText.TextWrapping = TextWrapping.Wrap;
            errorBar.Child = errorText;
            stack.Children.Add(errorBar);

            Grid footer = new Grid();
            footer.Margin = new Thickness(0, 18, 0, 0);
            footer.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            footer.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            footerLeft = new StackPanel();
            footerLeft.Orientation = Orientation.Horizontal;
            footerLeft.VerticalAlignment = VerticalAlignment.Center;
            Grid.SetColumn(footerLeft, 0);
            footer.Children.Add(footerLeft);
            footerRight = new StackPanel();
            footerRight.Orientation = Orientation.Horizontal;
            footerRight.VerticalAlignment = VerticalAlignment.Center;
            footerRight.HorizontalAlignment = HorizontalAlignment.Right;
            Grid.SetColumn(footerRight, 1);
            footer.Children.Add(footerRight);
            stack.Children.Add(footer);

            root.Children.Add(card);
            Content = root;
        }

        private Border MakeIconButton(string glyph, double fontSize, Action onClick)
        {
            Border button = new Border();
            button.Width = 26;
            button.Height = 26;
            button.CornerRadius = new CornerRadius(13);
            button.Background = System.Windows.Media.Brushes.Transparent;
            button.Cursor = Cursors.Hand;
            TextBlock text = new TextBlock();
            text.Text = glyph;
            text.FontSize = fontSize;
            text.Foreground = GrayBrush;
            text.HorizontalAlignment = HorizontalAlignment.Center;
            text.VerticalAlignment = VerticalAlignment.Center;
            text.Margin = new Thickness(0, -1, 0, 0);
            button.Child = text;
            button.MouseEnter += delegate { button.Background = HoverBrush; text.Foreground = InkBrush; };
            button.MouseLeave += delegate { button.Background = System.Windows.Media.Brushes.Transparent; text.Foreground = GrayBrush; };
            button.MouseLeftButtonDown += delegate(object sender, MouseButtonEventArgs e)
            {
                e.Handled = true;
                onClick();
            };
            return button;
        }

        private Border MakeActionButton(string label, bool primary, bool enabled, Action onClick)
        {
            Border button = new Border();
            button.CornerRadius = new CornerRadius(primary ? 19 : 12);
            button.Padding = new Thickness(primary ? 18 : 14, primary ? 9 : 8, primary ? 18 : 14, primary ? 9 : 8);
            button.Background = primary ? InkBrush : WhiteBrush;
            button.BorderBrush = primary ? InkBrush : HairlineBrush;
            button.BorderThickness = new Thickness(primary ? 0 : 1);
            button.Cursor = enabled ? Cursors.Hand : Cursors.Arrow;
            button.Opacity = enabled ? 1.0 : 0.36;
            button.VerticalAlignment = VerticalAlignment.Center;
            button.Margin = new Thickness(8, 0, 0, 0);
            TextBlock text = new TextBlock();
            text.Text = label;
            text.FontSize = 13;
            text.FontWeight = FontWeights.SemiBold;
            text.Foreground = primary ? WhiteBrush : InkBrush;
            text.HorizontalAlignment = HorizontalAlignment.Center;
            text.TextAlignment = TextAlignment.Center;
            button.Child = text;
            ButtonState buttonState = new ButtonState();
            buttonState.Text = text;
            buttonState.Primary = primary;
            buttonState.Allowed = enabled;
            button.Tag = buttonState;
            button.MouseEnter += delegate
            {
                if (!buttonState.Allowed) return;
                button.Background = primary ? InkHoverBrush : HoverBrush;
            };
            button.MouseLeave += delegate
            {
                button.Background = primary ? InkBrush : WhiteBrush;
            };
            button.MouseLeftButtonDown += delegate(object sender, MouseButtonEventArgs e)
            {
                if (!buttonState.Allowed) return;
                e.Handled = true;
                onClick();
            };
            return button;
        }

        private sealed class ButtonState
        {
            public TextBlock Text;
            public bool Primary;
            public bool Allowed;
        }

        private Border MakeLink(string label, bool enabled, Action onClick)
        {
            Border link = new Border();
            link.Background = System.Windows.Media.Brushes.Transparent;
            link.Padding = new Thickness(0, 4, 0, 4);
            link.Margin = new Thickness(0, 0, 14, 0);
            link.Cursor = enabled ? Cursors.Hand : Cursors.Arrow;
            link.Opacity = enabled ? 1.0 : 0.36;
            link.VerticalAlignment = VerticalAlignment.Center;
            TextBlock text = new TextBlock();
            text.Text = label;
            text.FontSize = 12.5;
            text.Foreground = GrayBrush;
            link.Child = text;
            link.MouseEnter += delegate { if (enabled) text.Foreground = InkBrush; };
            link.MouseLeave += delegate { text.Foreground = GrayBrush; };
            link.MouseLeftButtonDown += delegate(object sender, MouseButtonEventArgs e)
            {
                if (!enabled) return;
                e.Handled = true;
                onClick();
            };
            return link;
        }

        private TextBlock MakeText(string text, double fontSize, FontWeight weight, Brush foreground)
        {
            TextBlock block = new TextBlock();
            block.Text = text;
            block.FontSize = fontSize;
            block.FontWeight = weight;
            block.Foreground = foreground;
            block.TextWrapping = TextWrapping.Wrap;
            return block;
        }

        private void SendDismissAndHide()
        {
            Program.SendJson("{\"type\":\"action\",\"action\":\"dismiss\"}");
            suppressed = true;
            openGraceUntil = DateTime.MinValue;
            if (IsVisible)
            {
                Hide();
                Program.EmitVisibility(false, "dismissed");
            }
        }

        private void AttemptOpen()
        {
            bool activated = Program.TryActivateTarget(targetPath);
            if (!activated) Program.SendJson("{\"type\":\"action\",\"action\":\"open\"}");
            openGraceUntil = DateTime.UtcNow.AddMilliseconds(1500);
            if (IsVisible)
            {
                Hide();
                Program.EmitVisibility(false, "opened");
            }
        }

        private void Navigate(int delta)
        {
            if (state.Items.Count <= 1) return;
            index = (index + delta + state.Items.Count) % state.Items.Count;
            RebuildView(0);
            UpdateLayout();
            QueuePosition();
            Dispatcher.BeginInvoke(new Action(UpdateScrollHint), DispatcherPriority.Loaded);
        }

        private ItemUiState CurrentUiState()
        {
            if (index < 0 || index >= uiStates.Count) return null;
            return uiStates[index];
        }

        private PopupItem CurrentItem()
        {
            if (index < 0 || index >= state.Items.Count) return null;
            return state.Items[index];
        }

        private string CurrentKeyStep()
        {
            PopupItem item = CurrentItem();
            ItemUiState ui = CurrentUiState();
            if (item == null || ui == null) return "";
            return item.Key + "|" + item.Version + "|" + (item.Mode == "form" ? ui.Step.ToString(CultureInfo.InvariantCulture) : "0");
        }

        private void ApplyState(PopupState incoming)
        {
            if (shuttingDown) return;
            string oldKeyStep = CurrentKeyStep();
            double offset = bodyScroll.VerticalOffset;
            string oldKey = CurrentItem() != null ? CurrentItem().Key : null;
            int oldIndex = index;

            List<ItemUiState> newStates = new List<ItemUiState>();
            for (int i = 0; i < incoming.Items.Count; i++)
            {
                PopupItem item = incoming.Items[i];
                ItemUiState previous = null;
                for (int s = 0; s < uiStates.Count; s++)
                {
                    if (uiStates[s].Key == item.Key) { previous = uiStates[s]; break; }
                }
                if (previous != null && previous.Version == item.Version)
                {
                    string serverError = item.Error ?? "";
                    if (serverError != previous.ServerError)
                    {
                        previous.ServerError = serverError;
                        previous.Error = serverError;
                        if (serverError.Length > 0) previous.Busy = false;
                    }
                    newStates.Add(previous);
                }
                else
                {
                    ItemUiState fresh = new ItemUiState();
                    fresh.Key = item.Key;
                    fresh.Version = item.Version;
                    fresh.Error = item.Error ?? "";
                    fresh.ServerError = item.Error ?? "";
                    for (int q = 0; q < item.Questions.Count; q++)
                    {
                        QuestionUiState qs = new QuestionUiState();
                        qs.CustomVisible = item.Questions[q].Options.Count == 0;
                        fresh.Questions.Add(qs);
                    }
                    newStates.Add(fresh);
                }
            }

            int newIndex;
            string newKeyStep = IncomingKeyStep(incoming, newStates, oldKey, oldIndex, out newIndex);
            bool keepScroll = oldKeyStep.Length > 0 && oldKeyStep == newKeyStep;
            index = newIndex;
            state = incoming;
            uiStates = newStates;
            suppressed = incoming.Suppressed;
            canOpen = incoming.CanOpen;
            needsRebuild = true;
            if (IsVisible)
            {
                if (needsRebuild)
                {
                    RebuildView(keepScroll ? offset : 0);
                    needsRebuild = false;
                    UpdateLayout();
                    QueuePosition();
                }
            }
            EvaluateVisibility();
        }

        private string IncomingKeyStep(PopupState incoming, List<ItemUiState> newStates, string oldKey, int oldIndex, out int selectedIndex)
        {
            int newIndex = -1;
            if (incoming.Items.Count > 0 && oldKey != null)
            {
                for (int i = 0; i < incoming.Items.Count; i++)
                {
                    if (incoming.Items[i].Key == oldKey) { newIndex = i; break; }
                }
            }
            if (newIndex < 0)
            {
                if (incoming.Items.Count == 0) newIndex = 0;
                else newIndex = Math.Max(0, Math.Min(oldIndex, incoming.Items.Count - 1));
            }
            selectedIndex = newIndex;
            if (incoming.Items.Count == 0) return "";
            PopupItem item = incoming.Items[newIndex];
            ItemUiState ui = newIndex < newStates.Count ? newStates[newIndex] : null;
            return item.Key + "|" + item.Version + "|" + (item.Mode == "form" && ui != null ? ui.Step.ToString(CultureInfo.InvariantCulture) : "0");
        }

        private void EvaluateVisibility()
        {
            if (shuttingDown || hwnd == IntPtr.Zero) return;
            bool eligible = state.Items.Count > 0 && !suppressed && DateTime.UtcNow >= openGraceUntil;
            string reason;
            bool shouldShow = false;
            if (state.Items.Count == 0) reason = "idle";
            else if (suppressed) reason = "suppressed";
            else if (DateTime.UtcNow < openGraceUntil) reason = "opened";
            else if (eligible && Program.IsTargetForeground(targetPath, ignoreFocus)) reason = "focused";
            else if (eligible) { reason = "pending"; shouldShow = true; }
            else reason = "idle";

            if (shouldShow)
            {
                if (!IsVisible)
                {
                    if (needsRebuild)
                    {
                        RebuildView(0);
                        needsRebuild = false;
                    }
                    Opacity = 0;
                    Show();
                    UpdateLayout();
                    PositionWindow();
                    Opacity = 1;
                    Program.EmitVisibility(true, "pending");
                    Dispatcher.BeginInvoke(new Action(UpdateScrollHint), DispatcherPriority.Loaded);
                }
                else if (needsRebuild)
                {
                    RebuildView(bodyScroll.VerticalOffset);
                    needsRebuild = false;
                    UpdateLayout();
                    QueuePosition();
                }
            }
            else if (IsVisible)
            {
                Hide();
                Program.EmitVisibility(false, reason);
            }
        }

        private void QueuePosition()
        {
            if (positionQueued || shuttingDown) return;
            positionQueued = true;
            Dispatcher.BeginInvoke(new Action(delegate
            {
                positionQueued = false;
                if (IsVisible) PositionWindow();
            }), DispatcherPriority.Render);
        }

        private void PositionWindow()
        {
            if (hwnd == IntPtr.Zero || !IsVisible) return;
            System.Drawing.Point cursor = System.Windows.Forms.Cursor.Position;
            System.Windows.Forms.Screen screen = System.Windows.Forms.Screen.FromPoint(cursor);
            System.Drawing.Rectangle work = screen.WorkingArea;
            float scale = Program.GetScaleForPoint(cursor.X, cursor.Y);
            if (scale <= 0f) scale = 1f;

            double availableDip = work.Height / scale;
            double maxBody = Math.Max(140.0, Math.Min(400.0, availableDip - 205.0));
            if (Math.Abs(bodyScroll.MaxHeight - maxBody) > 1.0)
            {
                bodyScroll.MaxHeight = maxBody;
                UpdateLayout();
            }

            NativeMethods.RECT rect;
            if (!NativeMethods.GetWindowRect(hwnd, out rect)) return;
            int width = rect.Right - rect.Left;
            int height = rect.Bottom - rect.Top;
            int edge = (int)Math.Round(16f * scale);
            int margin = (int)Math.Round((float)(OuterMargin * scale));
            int x = work.Right - width + (margin - edge);
            int y = work.Bottom - height + (margin - edge);
            x = Math.Max(work.Left, x);
            y = Math.Max(work.Top, y);
            NativeMethods.SetWindowPos(hwnd, new IntPtr(-1), x, y, 0, 0, 0x0001 | 0x0004 | 0x0010);
            Dispatcher.BeginInvoke(new Action(UpdateScrollHint), DispatcherPriority.Loaded);
        }

        private void OnPreviewMouseWheel(object sender, MouseWheelEventArgs e)
        {
            if (bodyScroll == null || bodyScroll.ScrollableHeight <= 0) return;
            double next = bodyScroll.VerticalOffset - (e.Delta / 3.0);
            bodyScroll.ScrollToVerticalOffset(next);
            e.Handled = true;
        }

        private void UpdateScrollHintSoon()
        {
            if (!IsVisible) return;
            Dispatcher.BeginInvoke(new Action(UpdateScrollHint), DispatcherPriority.Loaded);
        }

        private void UpdateScrollHint()
        {
            if (bodyScroll == null || scrollHint == null) return;
            bool more = bodyScroll.ScrollableHeight > 0.5 && bodyScroll.VerticalOffset < bodyScroll.ScrollableHeight - 0.5;
            scrollHint.Visibility = more ? Visibility.Visible : Visibility.Collapsed;
        }

        private void RebuildView(double desiredScrollOffset)
        {
            PopupItem item = CurrentItem();
            ItemUiState ui = CurrentUiState();
            if (item == null || ui == null)
            {
                body.Children.Clear();
                footerLeft.Children.Clear();
                footerRight.Children.Clear();
                renderedKeyStep = "";
                return;
            }
            string keyStep = CurrentKeyStep();
            bool same = keyStep == renderedKeyStep;
            savedScrollOffset = same ? desiredScrollOffset : 0;
            renderedKeyStep = keyStep;

            optionRows = new List<OptionRowUi>();
            customTextBox = null;
            customHint = null;
            customBorder = null;
            currentQuestion = null;
            currentQuestionState = null;
            currentItem = item;
            currentItemState = ui;
            primaryButton = null;
            primaryLabel = null;
            primaryIsForm = false;
            primaryActionEnabled = true;

            bool multiple = state.Items.Count > 1;
            prevButton.Visibility = multiple ? Visibility.Visible : Visibility.Collapsed;
            nextButton.Visibility = multiple ? Visibility.Visible : Visibility.Collapsed;
            indexText.Visibility = multiple ? Visibility.Visible : Visibility.Collapsed;
            if (multiple) indexText.Text = (index + 1).ToString(CultureInfo.InvariantCulture) + " / " + state.Items.Count.ToString(CultureInfo.InvariantCulture);

            body.Children.Clear();
            footerLeft.Children.Clear();
            footerRight.Children.Clear();

            // Overline: eyebrow + optional badge.
            StackPanel overline = new StackPanel();
            overline.Orientation = Orientation.Horizontal;
            overline.Margin = new Thickness(0, 0, 0, 6);
            TextBlock eyebrow = MakeText(item.Eyebrow, 11, FontWeights.SemiBold, MutedBrush);
            eyebrow.VerticalAlignment = VerticalAlignment.Center;
            overline.Children.Add(eyebrow);
            if (!String.IsNullOrEmpty(item.Badge))
            {
                Border badge = new Border();
                badge.CornerRadius = new CornerRadius(8);
                badge.Background = SoftBrush;
                badge.Padding = new Thickness(7, 2, 7, 2);
                badge.Margin = new Thickness(8, 0, 0, 0);
                badge.VerticalAlignment = VerticalAlignment.Center;
                TextBlock badgeText = MakeText(item.Badge, 10.5, FontWeights.SemiBold, GrayBrush);
                badge.Child = badgeText;
                overline.Children.Add(badge);
            }
            body.Children.Add(overline);

            TextBlock title = MakeText(item.Title, 21, FontWeights.SemiBold, InkBrush);
            title.LineHeight = 28;
            title.LineStackingStrategy = LineStackingStrategy.BlockLineHeight;
            body.Children.Add(title);

            if (!String.IsNullOrEmpty(item.Message))
            {
                TextBlock message = MakeText(item.Message, 13.5, FontWeights.Normal, GrayBrush);
                message.LineHeight = 20;
                message.LineStackingStrategy = LineStackingStrategy.BlockLineHeight;
                message.Margin = new Thickness(0, 8, 0, 0);
                body.Children.Add(message);
            }

            if (item.Mode == "form" && item.Questions.Count > 0)
            {
                int step = Math.Max(0, Math.Min(ui.Step, item.Questions.Count - 1));
                ui.Step = step;
                PopupQuestion question = item.Questions[step];
                QuestionUiState qState = step < ui.Questions.Count ? ui.Questions[step] : null;
                if (qState == null)
                {
                    qState = new QuestionUiState();
                    qState.CustomVisible = question.Options.Count == 0;
                    ui.Questions.Add(qState);
                }
                currentQuestion = question;
                currentQuestionState = qState;

                if (item.Questions.Count > 1)
                {
                    string stepLabel = "问题 " + (step + 1).ToString(CultureInfo.InvariantCulture) + " / " + item.Questions.Count.ToString(CultureInfo.InvariantCulture);
                    if (!String.IsNullOrEmpty(question.Header)) stepLabel = question.Header + " · " + stepLabel;
                    TextBlock stepText = MakeText(stepLabel, 11.5, FontWeights.SemiBold, MutedBrush);
                    stepText.Margin = new Thickness(0, 14, 0, 6);
                    body.Children.Add(stepText);
                }

                TextBlock prompt = MakeText(question.Prompt, 16, FontWeights.SemiBold, InkBrush);
                prompt.LineHeight = 23;
                prompt.LineStackingStrategy = LineStackingStrategy.BlockLineHeight;
                prompt.Margin = new Thickness(0, item.Questions.Count > 1 ? 0 : 14, 0, 0);
                body.Children.Add(prompt);

                if (!String.IsNullOrEmpty(question.Detail))
                {
                    TextBlock detail = MakeText(question.Detail, 12.5, FontWeights.Normal, GrayBrush);
                    detail.LineHeight = 19;
                    detail.LineStackingStrategy = LineStackingStrategy.BlockLineHeight;
                    detail.Margin = new Thickness(0, 6, 0, 0);
                    body.Children.Add(detail);
                }

                if (question.Options.Count > 0)
                {
                    StackPanel options = new StackPanel();
                    options.Orientation = Orientation.Vertical;
                    options.Margin = new Thickness(0, 12, 0, 0);
                    for (int o = 0; o < question.Options.Count; o++)
                    {
                        options.Children.Add(BuildOptionRow(item, ui, question, qState, question.Options[o]));
                    }
                    body.Children.Add(options);

                    Border toggle = MakeLink(qState.CustomVisible ? "收起其他回答" : "其他回答…", !ui.Busy, delegate
                    {
                        if (ui.Busy) return;
                        qState.CustomVisible = !qState.CustomVisible;
                        if (qState.CustomVisible) scrollToBottomPending = true;
                        double offset = bodyScroll.VerticalOffset;
                        RebuildView(offset);
                        UpdateLayout();
                        QueuePosition();
                    });
                    toggle.HorizontalAlignment = HorizontalAlignment.Left;
                    toggle.Margin = new Thickness(0, 2, 0, 0);
                    body.Children.Add(toggle);
                }
                else
                {
                    qState.CustomVisible = true;
                }

                if (qState.CustomVisible)
                {
                    body.Children.Add(BuildCustomInput(item, ui, question, qState));
                }
            }

            // Footer: quiet link / previous step on the left; actions on the right.
            if (item.Kind != "notice")
            {
                footerLeft.Children.Add(MakeLink("在 DSH 中查看", true, AttemptOpen));
            }

            if (item.Mode == "form" && item.Questions.Count > 0)
            {
                if (ui.Step > 0)
                {
                    Border back = MakeLink("上一步", !ui.Busy, delegate
                    {
                        if (ui.Busy) return;
                        ui.Step = Math.Max(0, ui.Step - 1);
                        RebuildView(0);
                        UpdateLayout();
                        QueuePosition();
                    });
                    footerLeft.Children.Add(back);
                }
                bool last = ui.Step >= item.Questions.Count - 1;
                string label = ui.Busy ? "正在提交…" : (last ? (item.SubmitLabel.Length > 0 ? item.SubmitLabel : "提交") : "下一步");
                bool canProceed = !ui.Busy && IsCurrentQuestionAnswered();
                primaryIsForm = true;
                primaryActionEnabled = canProceed;
                Border primary = MakeActionButton(label, true, true, delegate
                {
                    if (ui.Busy || !IsCurrentQuestionAnswered()) return;
                    if (last) SubmitForm(item, ui);
                    else
                    {
                        ui.Step++;
                        RebuildView(0);
                        UpdateLayout();
                        QueuePosition();
                    }
                });
                primaryButton = primary;
                ButtonState bs = primary.Tag as ButtonState;
                if (bs != null) primaryLabel = bs.Text;
                UpdateFooterState();
                footerRight.Children.Add(primary);
            }
            else
            {
                bool hasPrimary = false;
                for (int a = 0; a < item.Actions.Count; a++)
                {
                    PopupAction action = item.Actions[a];
                    if (action.Id == "__open__")
                    {
                        if (!canOpen) continue;
                        Border open = MakeActionButton(action.Label, true, true, AttemptOpen);
                        footerRight.Children.Add(open);
                        hasPrimary = true;
                        continue;
                    }
                    bool isPrimary = action.Style == "primary";
                    bool enabled = !ui.Busy;
                    string label = ui.Busy && isPrimary ? "正在提交…" : action.Label;
                    PopupAction captured = action;
                    Border button = MakeActionButton(label, isPrimary, enabled, delegate
                    {
                        if (ui.Busy) return;
                        RespondAction(item, ui, captured.Id);
                    });
                    if (isPrimary && !hasPrimary)
                    {
                        primaryButton = button;
                        ButtonState bs = button.Tag as ButtonState;
                        if (bs != null) primaryLabel = bs.Text;
                        hasPrimary = true;
                    }
                    footerRight.Children.Add(button);
                }
            }

            errorBar.Visibility = String.IsNullOrEmpty(ui.Error) ? Visibility.Collapsed : Visibility.Visible;
            errorText.Text = ui.Error;
            body.IsEnabled = !ui.Busy;
            bodyScroll.Opacity = ui.Busy ? 0.62 : 1.0;

            Dispatcher.BeginInvoke(new Action(delegate
            {
                try
                {
                    bodyScroll.UpdateLayout();
                    double targetOffset = scrollToBottomPending ? bodyScroll.ScrollableHeight : Math.Max(0, Math.Min(savedScrollOffset, bodyScroll.ScrollableHeight));
                    scrollToBottomPending = false;
                    bodyScroll.ScrollToVerticalOffset(targetOffset);
                    UpdateScrollHint();
                }
                catch
                {
                }
            }), DispatcherPriority.Loaded);
        }

        private Border BuildOptionRow(PopupItem item, ItemUiState ui, PopupQuestion question, QuestionUiState qState, PopupOption option)
        {
            bool selected = qState.Selected.Contains(option.Id);
            Border row = new Border();
            row.CornerRadius = new CornerRadius(12);
            row.Padding = new Thickness(12, 10, 12, 10);
            row.Margin = new Thickness(0, 0, 0, 8);
            row.Background = WhiteBrush;
            row.BorderThickness = new Thickness(1.5);
            row.BorderBrush = selected ? InkBrush : HairlineBrush;
            row.Cursor = ui.Busy ? Cursors.Arrow : Cursors.Hand;
            row.Opacity = ui.Busy ? 0.6 : 1.0;

            Grid grid = new Grid();
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            Grid icon = new Grid();
            icon.Width = 18;
            icon.Height = 18;
            icon.Margin = new Thickness(0, 1, 11, 0);
            icon.VerticalAlignment = VerticalAlignment.Top;
            OptionRowUi rowUi = new OptionRowUi();
            rowUi.Row = row;
            rowUi.Option = option;
            rowUi.Multi = question.Multi;

            if (!question.Multi)
            {
                System.Windows.Shapes.Ellipse ring = new System.Windows.Shapes.Ellipse();
                ring.Width = 18;
                ring.Height = 18;
                ring.StrokeThickness = 1.5;
                ring.Stroke = selected ? InkBrush : MutedBrush;
                System.Windows.Shapes.Ellipse dot = new System.Windows.Shapes.Ellipse();
                dot.Width = 8;
                dot.Height = 8;
                dot.Fill = InkBrush;
                dot.HorizontalAlignment = HorizontalAlignment.Center;
                dot.VerticalAlignment = VerticalAlignment.Center;
                dot.Visibility = selected ? Visibility.Visible : Visibility.Collapsed;
                icon.Children.Add(ring);
                icon.Children.Add(dot);
                rowUi.Ring = ring;
                rowUi.Dot = dot;
            }
            else
            {
                Border check = new Border();
                check.Width = 18;
                check.Height = 18;
                check.CornerRadius = new CornerRadius(5);
                check.Background = selected ? InkBrush : WhiteBrush;
                check.BorderBrush = selected ? InkBrush : MutedBrush;
                check.BorderThickness = new Thickness(1.5);
                TextBlock glyph = new TextBlock();
                glyph.Text = "✓";
                glyph.FontSize = 11;
                glyph.FontWeight = FontWeights.Bold;
                glyph.Foreground = WhiteBrush;
                glyph.HorizontalAlignment = HorizontalAlignment.Center;
                glyph.VerticalAlignment = VerticalAlignment.Center;
                glyph.Visibility = selected ? Visibility.Visible : Visibility.Collapsed;
                check.Child = glyph;
                icon.Children.Add(check);
                rowUi.Check = check;
                rowUi.Glyph = glyph;
            }
            Grid.SetColumn(icon, 0);
            grid.Children.Add(icon);

            StackPanel texts = new StackPanel();
            texts.Orientation = Orientation.Vertical;
            TextBlock label = MakeText(option.Label, 13.5, FontWeights.SemiBold, InkBrush);
            label.LineHeight = 19;
            label.LineStackingStrategy = LineStackingStrategy.BlockLineHeight;
            texts.Children.Add(label);
            if (!String.IsNullOrEmpty(option.Description))
            {
                TextBlock description = MakeText(option.Description, 11.5, FontWeights.Normal, GrayBrush);
                description.LineHeight = 17;
                description.LineStackingStrategy = LineStackingStrategy.BlockLineHeight;
                description.Margin = new Thickness(0, 2, 0, 0);
                texts.Children.Add(description);
            }
            Grid.SetColumn(texts, 1);
            grid.Children.Add(texts);
            row.Child = grid;

            bool isSelected = selected;
            row.MouseEnter += delegate
            {
                if (ui.Busy) return;
                if (!isSelected) row.BorderBrush = GrayBrush;
            };
            row.MouseLeave += delegate
            {
                if (!isSelected) row.BorderBrush = HairlineBrush;
            };
            row.MouseLeftButtonDown += delegate(object sender, MouseButtonEventArgs e)
            {
                if (ui.Busy) return;
                e.Handled = true;
                OnOptionClick(item, ui, question, qState, option);
            };

            optionRows.Add(rowUi);
            return row;
        }

        private void OnOptionClick(PopupItem item, ItemUiState ui, PopupQuestion question, QuestionUiState qState, PopupOption option)
        {
            if (ui.Busy) return;
            if (question.Multi)
            {
                if (!qState.Selected.Remove(option.Id)) qState.Selected.Add(option.Id);
                UpdateOptionVisuals();
                UpdateFooterState();
                return;
            }
            // Single-select: choosing an option replaces a custom answer.
            bool hadCustom = qState.CustomVisible;
            qState.Selected.Clear();
            qState.Selected.Add(option.Id);
            qState.Custom = "";
            qState.CustomVisible = false;
            double offset = bodyScroll.VerticalOffset;
            RebuildView(offset);
            UpdateLayout();
            QueuePosition();
        }

        private void UpdateOptionVisuals()
        {
            if (currentQuestionState == null) return;
            for (int i = 0; i < optionRows.Count; i++)
            {
                OptionRowUi row = optionRows[i];
                bool selected = currentQuestionState.Selected.Contains(row.Option.Id);
                row.Row.BorderBrush = selected ? InkBrush : HairlineBrush;
                if (row.Multi)
                {
                    row.Check.Background = selected ? InkBrush : WhiteBrush;
                    row.Check.BorderBrush = selected ? InkBrush : MutedBrush;
                    row.Glyph.Visibility = selected ? Visibility.Visible : Visibility.Collapsed;
                }
                else
                {
                    row.Ring.Stroke = selected ? InkBrush : MutedBrush;
                    row.Dot.Visibility = selected ? Visibility.Visible : Visibility.Collapsed;
                }
            }
        }

        private Border BuildCustomInput(PopupItem item, ItemUiState ui, PopupQuestion question, QuestionUiState qState)
        {
            customBorder = new Border();
            customBorder.CornerRadius = new CornerRadius(12);
            customBorder.Background = WhiteBrush;
            customBorder.BorderBrush = HairlineBrush;
            customBorder.BorderThickness = new Thickness(1.5);
            customBorder.Margin = new Thickness(0, 8, 0, 0);
            customBorder.MinHeight = 62;
            customBorder.MaxHeight = 116;

            Grid grid = new Grid();
            TextBlock hint = new TextBlock();
            hint.Text = "输入你的回答…";
            hint.FontSize = 13;
            hint.Foreground = Solid(161, 161, 166);
            hint.Margin = new Thickness(12, 10, 12, 0);
            hint.VerticalAlignment = VerticalAlignment.Top;
            hint.IsHitTestVisible = false;
            hint.Visibility = String.IsNullOrEmpty(qState.Custom) ? Visibility.Visible : Visibility.Collapsed;
            grid.Children.Add(hint);

            TextBox box = new TextBox();
            box.Text = qState.Custom;
            box.AcceptsReturn = true;
            box.TextWrapping = TextWrapping.Wrap;
            box.BorderThickness = new Thickness(0);
            box.Background = System.Windows.Media.Brushes.Transparent;
            box.Foreground = InkBrush;
            box.CaretBrush = InkBrush;
            box.SelectionBrush = GrayBrush;
            box.FontSize = 13.5;
            box.FontFamily = fontFamily;
            box.Padding = new Thickness(11, 9, 11, 9);
            box.MinHeight = 60;
            box.MaxHeight = 112;
            box.VerticalScrollBarVisibility = ScrollBarVisibility.Auto;
            box.VerticalContentAlignment = VerticalAlignment.Top;
            box.IsEnabled = !ui.Busy;
            box.PreviewMouseLeftButtonDown += delegate
            {
                if (ui.Busy) return;
                if (!IsActive)
                {
                    try { Activate(); }
                    catch { }
                }
                Dispatcher.BeginInvoke(new Action(delegate
                {
                    try { box.Focus(); }
                    catch { }
                }), DispatcherPriority.Input);
            };
            box.TextChanged += delegate
            {
                qState.Custom = box.Text;
                hint.Visibility = box.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
                if (!question.Multi && box.Text.Trim().Length > 0 && qState.Selected.Count > 0)
                {
                    qState.Selected.Clear();
                    UpdateOptionVisuals();
                }
                UpdateFooterState();
            };
            box.GotKeyboardFocus += delegate
            {
                customBorder.BorderBrush = InkBrush;
                box.BringIntoView();
            };
            box.LostKeyboardFocus += delegate { customBorder.BorderBrush = HairlineBrush; };
            box.PreviewKeyDown += delegate(object sender, KeyEventArgs e)
            {
                if (e.Key == Key.Enter && (Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.Control)
                {
                    e.Handled = true;
                    TriggerFormPrimary();
                }
            };
            grid.Children.Add(box);

            customBorder.Child = grid;
            customTextBox = box;
            customHint = hint;
            customBorder.MouseLeftButtonDown += delegate
            {
                if (ui.Busy) return;
                if (!IsActive) Activate();
                Dispatcher.BeginInvoke(new Action(delegate
                {
                    try { box.Focus(); box.CaretIndex = box.Text.Length; }
                    catch { }
                }), DispatcherPriority.Input);
            };
            return customBorder;
        }

        private void TriggerFormPrimary()
        {
            PopupItem item = CurrentItem();
            ItemUiState ui = CurrentUiState();
            if (item == null || ui == null || item.Mode != "form" || ui.Busy) return;
            if (!IsCurrentQuestionAnswered()) return;
            if (ui.Step >= item.Questions.Count - 1) SubmitForm(item, ui);
            else
            {
                ui.Step++;
                RebuildView(0);
                UpdateLayout();
                QueuePosition();
            }
        }

        private bool IsCurrentQuestionAnswered()
        {
            ItemUiState ui = CurrentUiState();
            PopupItem item = CurrentItem();
            if (ui == null || item == null || item.Mode != "form" || item.Questions.Count == 0) return false;
            int step = Math.Max(0, Math.Min(ui.Step, item.Questions.Count - 1));
            QuestionUiState qState = step < ui.Questions.Count ? ui.Questions[step] : null;
            if (qState == null) return false;
            bool hasCustom = qState.CustomVisible && !String.IsNullOrEmpty(qState.Custom.Trim());
            return qState.Selected.Count > 0 || hasCustom;
        }

        private void UpdateFooterState()
        {
            if (primaryButton == null || !primaryIsForm) return;
            bool enabled = currentItemState != null && !currentItemState.Busy && IsCurrentQuestionAnswered();
            primaryActionEnabled = enabled;
            ButtonState buttonState = primaryButton.Tag as ButtonState;
            if (buttonState != null) buttonState.Allowed = enabled;
            primaryButton.Opacity = enabled ? 1.0 : 0.36;
            primaryButton.Cursor = enabled ? Cursors.Hand : Cursors.Arrow;
        }

        private void SubmitForm(PopupItem item, ItemUiState ui)
        {
            if (ui.Busy) return;
            List<object> answers = new List<object>();
            for (int i = 0; i < item.Questions.Count; i++)
            {
                PopupQuestion question = item.Questions[i];
                QuestionUiState qState = i < ui.Questions.Count ? ui.Questions[i] : null;
                Dictionary<string, object> answer = new Dictionary<string, object>();
                answer["id"] = question.Id;
                List<string> selected = new List<string>();
                if (qState != null) foreach (string id in qState.Selected) selected.Add(id);
                answer["selected"] = selected;
                if (qState != null && qState.CustomVisible && !String.IsNullOrEmpty(qState.Custom.Trim()))
                {
                    answer["custom"] = qState.Custom.Trim();
                }
                if (selected.Count == 0 && !answer.ContainsKey("custom"))
                {
                    ui.Step = i;
                    RebuildView(0);
                    UpdateLayout();
                    QueuePosition();
                    return;
                }
                answers.Add(answer);
            }
            Dictionary<string, object> response = new Dictionary<string, object>();
            response["answers"] = answers;
            Respond(item, ui, response);
        }

        private void RespondAction(PopupItem item, ItemUiState ui, string actionId)
        {
            if (ui.Busy) return;
            Dictionary<string, object> response = new Dictionary<string, object>();
            response["actionId"] = actionId;
            Respond(item, ui, response);
        }

        private void Respond(PopupItem item, ItemUiState ui, Dictionary<string, object> response)
        {
            ui.Busy = true;
            ui.Error = "";
            RebuildView(bodyScroll.VerticalOffset);
            UpdateLayout();
            QueuePosition();
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            Dictionary<string, object> message = new Dictionary<string, object>();
            message["type"] = "action";
            message["action"] = "respond";
            message["key"] = item.Key;
            message["response"] = response;
            Program.SendJson(serializer.Serialize(message));
        }

        private static string NormalizePath(string raw)
        {
            if (String.IsNullOrEmpty(raw)) return "";
            try { return Path.GetFullPath(raw); }
            catch { return raw; }
        }
    }
}
