using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading;
using System.ComponentModel;
using System.Windows.Forms;
using Microsoft.Win32;

namespace AerolabInstaller
{
    public class InstallerForm : Form
    {
        private ProgressBar progressBar;
        private Label statusLabel;
        private Button launchButton;
        private string installDir;

        // Release version reported to Windows' "Apps & features" list. scripts/package-chromium-free.js
        // rewrites this constant with the real release version at package time, so the uninstall entry
        // always matches the installer filename; the value below is only a direct-compile fallback.
        private const string DisplayVersion = "1.2.0";

        public InstallerForm()
        {
            Text = "AEROLAB Setup";
            Width = 480;
            Height = 260;
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            BackColor = Color.FromArgb(15, 23, 42); // #0f172a
            ForeColor = Color.White;

            try
            {
                string baseDir = AppDomain.CurrentDomain.BaseDirectory;
                string icoPath = Path.Combine(baseDir, "aerolab.ico");
                if (File.Exists(icoPath))
                {
                    Icon = new Icon(icoPath);
                }
            }
            catch {}

            Label titleLabel = new Label
            {
                Text = "AEROLAB Setup",
                Font = new Font("Segoe UI", 16, FontStyle.Bold),
                ForeColor = Color.White,
                Location = new Point(24, 20),
                AutoSize = true
            };
            Controls.Add(titleLabel);

            Label descLabel = new Label
            {
                Text = "Installing AEROLAB Physiological Running Analytics...",
                Font = new Font("Segoe UI", 10),
                ForeColor = Color.FromArgb(148, 163, 184), // #94a3b8
                Location = new Point(26, 56),
                AutoSize = true
            };
            Controls.Add(descLabel);

            progressBar = new ProgressBar
            {
                Location = new Point(26, 95),
                Width = 412,
                Height = 24,
                Style = ProgressBarStyle.Marquee
            };
            Controls.Add(progressBar);

            statusLabel = new Label
            {
                Text = "Preparing installation...",
                Font = new Font("Segoe UI", 9),
                ForeColor = Color.FromArgb(203, 213, 225),
                Location = new Point(26, 130),
                AutoSize = true
            };
            Controls.Add(statusLabel);

            launchButton = new Button
            {
                Text = "Launch AEROLAB",
                Font = new Font("Segoe UI", 10, FontStyle.Bold),
                BackColor = Color.FromArgb(59, 130, 246),
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat,
                Location = new Point(280, 165),
                Width = 158,
                Height = 36,
                Visible = false
            };
            launchButton.FlatAppearance.BorderSize = 0;
            launchButton.Click += (s, e) =>
            {
                string exePath = Path.Combine(installDir, "AEROLAB.exe");
                if (File.Exists(exePath))
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = exePath,
                        WorkingDirectory = installDir
                    });
                }
                Close();
            };
            Controls.Add(launchButton);

            Shown += (s, e) => StartInstall();
        }

        private void StartInstall()
        {
            BackgroundWorker worker = new BackgroundWorker();
            worker.DoWork += (s, args) =>
            {
                installDir = DefaultInstallDir();
                Install(installDir, ReportStatus);
            };

            worker.RunWorkerCompleted += (s, args) =>
            {
                if (args.Error != null)
                {
                    progressBar.Visible = false;
                    statusLabel.Text = "Installation failed: " + args.Error.Message;
                    statusLabel.ForeColor = Color.Red;
                    MessageBox.Show("Installation Error:\n\n" + args.Error.Message, "AEROLAB Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                else
                {
                    progressBar.Style = ProgressBarStyle.Blocks;
                    progressBar.Value = 100;
                    statusLabel.Text = "Installation completed successfully!";
                    statusLabel.ForeColor = Color.FromArgb(74, 222, 128); // #4ade80
                    launchButton.Visible = true;
                }
            };

            worker.RunWorkerAsync();
        }

        private void ReportStatus(string text)
        {
            if (InvokeRequired)
            {
                Invoke(new Action<string>(ReportStatus), text);
                return;
            }
            statusLabel.Text = text;
        }

        private static string DefaultInstallDir()
        {
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(Path.Combine(localAppData, "Programs"), "AEROLAB");
        }

        /**
         * Shared install routine used by both the interactive window and the silent
         * switch the in-app updater passes. Silent installs run while the previous
         * build is still shutting down, so file replacement retries briefly instead
         * of failing on a transient sharing violation.
         */
        private static void StopRunningInstances(string targetDir)
        {
            string normalizedTarget = Path.GetFullPath(targetDir).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            int selfPid = Process.GetCurrentProcess().Id;
            foreach (Process proc in Process.GetProcesses())
            {
                if (proc.Id == selfPid) continue;
                try
                {
                    string exePath = proc.MainModule != null ? proc.MainModule.FileName : null;
                    if (!string.IsNullOrEmpty(exePath) &&
                        exePath.StartsWith(normalizedTarget, StringComparison.OrdinalIgnoreCase))
                    {
                        proc.Kill();
                        proc.WaitForExit(3000);
                    }
                }
                catch {}
            }
        }

        private static void Install(string targetDir, Action<string> report)
        {
            report("Creating application directory...");
            if (!Directory.Exists(targetDir))
            {
                Directory.CreateDirectory(targetDir);
            }

            report("Stopping running AEROLAB instances...");
            StopRunningInstances(targetDir);

            report("Extracting application files...");
            Stream zipStream = null;
            Assembly assembly = Assembly.GetExecutingAssembly();

            foreach (string name in assembly.GetManifestResourceNames())
            {
                if (name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
                {
                    zipStream = assembly.GetManifestResourceStream(name);
                    break;
                }
            }

            if (zipStream != null)
            {
                using (ZipArchive archive = new ZipArchive(zipStream))
                {
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        string destPath = Path.Combine(targetDir, entry.FullName);
                        if (string.IsNullOrEmpty(entry.Name))
                        {
                            Directory.CreateDirectory(destPath);
                        }
                        else
                        {
                            Directory.CreateDirectory(Path.GetDirectoryName(destPath));
                            ExtractWithRetry(entry, destPath);
                        }
                    }
                }
            }
            else
            {
                // Fallback to local zip file if not embedded
                string baseDir = AppDomain.CurrentDomain.BaseDirectory;
                string localZip = Path.Combine(baseDir, "AEROLAB-Windows.zip");
                if (File.Exists(localZip))
                {
                    ZipFile.ExtractToDirectory(localZip, targetDir);
                }
                else
                {
                    throw new FileNotFoundException("Application payload zip was not found.");
                }
            }

            report("Creating Start Menu and Desktop shortcuts...");
            string exePath = Path.Combine(targetDir, "AEROLAB.exe");
            string icoPath = Path.Combine(targetDir, "aerolab.ico");

            // Desktop shortcut
            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            CreateShortcut(Path.Combine(desktop, "AEROLAB.lnk"), exePath, icoPath);

            // Start Menu shortcut
            string startMenu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), "Programs");
            CreateShortcut(Path.Combine(startMenu, "AEROLAB.lnk"), exePath, icoPath);

            report("Registering in Windows Programs...");
            RegisterUninstall(targetDir, icoPath);
        }

        private static void ExtractWithRetry(ZipArchiveEntry entry, string destPath)
        {
            int attempt = 0;
            while (true)
            {
                try
                {
                    entry.ExtractToFile(destPath, true);
                    return;
                }
                catch (IOException)
                {
                    attempt++;
                    if (attempt >= 30) throw;
                    Thread.Sleep(500);
                }
                catch (UnauthorizedAccessException)
                {
                    attempt++;
                    if (attempt >= 30) throw;
                    Thread.Sleep(500);
                }
            }
        }

        private static void CreateShortcut(string lnkPath, string targetPath, string iconPath)
        {
            try
            {
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType != null)
                {
                    dynamic shell = Activator.CreateInstance(shellType);
                    dynamic shortcut = shell.CreateShortcut(lnkPath);
                    shortcut.TargetPath = targetPath;
                    shortcut.WorkingDirectory = Path.GetDirectoryName(targetPath);
                    if (File.Exists(iconPath))
                    {
                        shortcut.IconLocation = iconPath;
                    }
                    shortcut.Description = "AEROLAB - Physiological Running Analytics";
                    shortcut.Save();
                }
            }
            catch {}
        }

        private static void RegisterUninstall(string path, string iconPath)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\AEROLAB"))
                {
                    if (key != null)
                    {
                        key.SetValue("DisplayName", "AEROLAB");
                        key.SetValue("DisplayVersion", DisplayVersion);
                        key.SetValue("Publisher", "AEROLAB");
                        key.SetValue("InstallLocation", path);
                        key.SetValue("DisplayIcon", iconPath);
                        key.SetValue("UninstallString", "\"" + Path.Combine(path, "Uninstall.bat") + "\"");
                    }
                }

                // Write a simple uninstaller bat file
                string uninstallerBat = Path.Combine(path, "Uninstall.bat");
                string batContent = "@echo off\r\n" +
                    "taskkill /f /im node.exe >nul 2>&1\r\n" +
                    "del /q \"%USERPROFILE%\\Desktop\\AEROLAB.lnk\" >nul 2>&1\r\n" +
                    "del /q \"%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\AEROLAB.lnk\" >nul 2>&1\r\n" +
                    "reg delete \"HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\AEROLAB\" /f >nul 2>&1\r\n" +
                    "echo AEROLAB uninstalled successfully.\r\n" +
                    "rmdir /s /q \"" + path + "\"\r\n";
                File.WriteAllText(uninstallerBat, batContent);
            }
            catch {}
        }

        /**
         * Silent install path: /S or --silent. The in-app updater downloads the
         * installer and the launcher starts it this way, so no window may appear
         * and AEROLAB has to come back up by itself once files are replaced.
         */
        private static void RunSilentInstall()
        {
            try
            {
                string targetDir = DefaultInstallDir();
                Install(targetDir, IgnoreStatus);

                string exePath = Path.Combine(targetDir, "AEROLAB.exe");
                if (File.Exists(exePath))
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = exePath,
                        WorkingDirectory = targetDir
                    });
                }
                Environment.Exit(0);
            }
            catch (Exception error)
            {
                try
                {
                    File.WriteAllText(
                        Path.Combine(Path.GetTempPath(), "aerolab-update-error.log"),
                        DateTime.Now.ToString("o") + Environment.NewLine + error.ToString() + Environment.NewLine);
                }
                catch {}
                Environment.Exit(1);
            }
        }

        private static void IgnoreStatus(string text)
        {
        }

        [STAThread]
        static void Main(string[] args)
        {
            bool silent = false;
            foreach (string argument in args)
            {
                if (string.Equals(argument, "/S", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(argument, "--silent", StringComparison.OrdinalIgnoreCase))
                {
                    silent = true;
                    break;
                }
            }

            if (silent)
            {
                RunSilentInstall();
                return;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new InstallerForm());
        }
    }
}
