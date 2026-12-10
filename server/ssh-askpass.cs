using System;
using System.IO;
using System.Management;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;

internal static class SshAskPass
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr CommandLineToArgvW(string commandLine, out int count);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr memory);

    private static string[] ReadSshArguments(int count)
    {
        using (var current = new ManagementObject("Win32_Process.Handle='" +
            System.Diagnostics.Process.GetCurrentProcess().Id + "'"))
        using (var parent = new ManagementObject("Win32_Process.Handle='" +
            current["ParentProcessId"] + "'"))
        {
            string ssh = Path.Combine(Environment.SystemDirectory, "OpenSSH", "ssh.exe");
            if (!String.Equals((string)parent["ExecutablePath"], ssh, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException();

            int actual;
            IntPtr argv = CommandLineToArgvW((string)parent["CommandLine"], out actual);
            if (argv == IntPtr.Zero) throw new InvalidOperationException();
            try
            {
                if (actual <= count) throw new InvalidOperationException();
                string[] args = new string[count];
                for (int i = 0; i < count; i++)
                    args[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(argv, (i + 1) * IntPtr.Size));
                return args;
            }
            finally { LocalFree(argv); }
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            int argc;
            string ticket = Environment.GetEnvironmentVariable("RW_SSH_ASKPASS_TICKET");
            Uri endpoint;
            if (args.Length != 1 || !args[0].TrimEnd().EndsWith("password:", StringComparison.OrdinalIgnoreCase) ||
                !Int32.TryParse(Environment.GetEnvironmentVariable("RW_SSH_ASKPASS_ARGC"), out argc) ||
                argc < 1 || argc > 64 || String.IsNullOrEmpty(ticket) ||
                !Uri.TryCreate(Environment.GetEnvironmentVariable("RW_SSH_ASKPASS_URL"), UriKind.Absolute, out endpoint) ||
                endpoint.Scheme != "http" || endpoint.Host != "127.0.0.1" ||
                endpoint.AbsolutePath != "/api/ssh/askpass")
                return 1;

            string[] sshArguments = ReadSshArguments(argc);
            string password = Clipboard.GetText(TextDataFormat.UnicodeText);
            if (String.IsNullOrEmpty(password) || password.IndexOfAny(new[] { '\r', '\n', '\0' }) >= 0)
                return 1;

            string proof;
            using (var hmac = new HMACSHA256(Encoding.ASCII.GetBytes(ticket)))
            {
                byte[] input = Encoding.UTF8.GetBytes(String.Join("\0", sshArguments) + "\0\0" + password);
                proof = BitConverter.ToString(hmac.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
            }
            byte[] body = Encoding.ASCII.GetBytes("{\"proof\":\"" + proof + "\"}");
            var request = (HttpWebRequest)WebRequest.Create(endpoint);
            request.Method = "POST";
            request.Proxy = null;
            request.AllowAutoRedirect = false;
            request.Timeout = request.ReadWriteTimeout = 5000;
            request.ContentType = "application/json";
            request.Headers[HttpRequestHeader.Authorization] = "Bearer " + ticket;
            request.ContentLength = body.Length;
            using (var output = request.GetRequestStream()) output.Write(body, 0, body.Length);
            using (var result = (HttpWebResponse)request.GetResponse())
                if (result.StatusCode != HttpStatusCode.OK) return 1;

            byte[] answer = Encoding.UTF8.GetBytes(password + "\n");
            using (var output = Console.OpenStandardOutput()) output.Write(answer, 0, answer.Length);
            return 0;
        }
        catch
        {
            Console.Error.WriteLine("Release Workbench could not authorize the clipboard password. Copy it again for this SSH command.");
            return 1;
        }
    }
}
