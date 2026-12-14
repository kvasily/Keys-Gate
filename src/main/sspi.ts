// Kerberos single sign-on on Windows through SSPI, using the ticket from the Windows domain logon.
// A Windows PowerShell helper calls secur32.dll (InitializeSecurityContext and MakeSignature, as
// GSS-API would) and talks JSON lines with us, so no native module is needed. Electron-free.
import { spawn, type ChildProcess } from 'node:child_process';

export const SSPI_HELPER = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SkrtSspi {
  [StructLayout(LayoutKind.Sequential)] struct SecHandle { public IntPtr Lower; public IntPtr Upper; }
  [StructLayout(LayoutKind.Sequential)] struct SecBuffer { public int cbBuffer; public int BufferType; public IntPtr pvBuffer; }
  [StructLayout(LayoutKind.Sequential)] struct SecBufferDesc { public int ulVersion; public int cBuffers; public IntPtr pBuffers; }
  [StructLayout(LayoutKind.Sequential)] struct Sizes { public int cbMaxToken; public int cbMaxSignature; public int cbBlockSize; public int cbSecurityTrailer; }
  [DllImport("secur32.dll", CharSet = CharSet.Unicode)]
  static extern int AcquireCredentialsHandleW(string principal, string package, int credUse, IntPtr logonId, IntPtr authData, IntPtr getKeyFn, IntPtr getKeyArg, ref SecHandle cred, out long expiry);
  [DllImport("secur32.dll", CharSet = CharSet.Unicode)]
  static extern int InitializeSecurityContextW(ref SecHandle cred, IntPtr ctx, string target, int req, int r1, int rep, IntPtr input, int r2, ref SecHandle newCtx, ref SecBufferDesc output, out int attrs, out long expiry);
  [DllImport("secur32.dll", CharSet = CharSet.Unicode, EntryPoint = "InitializeSecurityContextW")]
  static extern int InitializeSecurityContextNext(ref SecHandle cred, ref SecHandle ctx, string target, int req, int r1, int rep, ref SecBufferDesc input, int r2, ref SecHandle newCtx, ref SecBufferDesc output, out int attrs, out long expiry);
  [DllImport("secur32.dll")] static extern int QueryContextAttributesW(ref SecHandle ctx, int attr, out Sizes sizes);
  [DllImport("secur32.dll")] static extern int MakeSignature(ref SecHandle ctx, int qop, ref SecBufferDesc msg, int seq);
  [DllImport("secur32.dll")] static extern int FreeContextBuffer(IntPtr p);
  [DllImport("secur32.dll")] static extern int DeleteSecurityContext(ref SecHandle ctx);
  [DllImport("secur32.dll")] static extern int FreeCredentialsHandle(ref SecHandle cred);

  const int OUTBOUND = 2, REQ = 0x2 | 0x10000 | 0x100, NATIVE = 0x10, TOKEN = 2, DATA = 1;
  const int OK = 0, CONTINUE = 0x00090312;
  static SecHandle cred, ctx;
  static bool haveCred, haveCtx;
  static string target;

  static string Hex(int code) { return "0x" + code.ToString("X8"); }

  public static string Init(string spn) {
    target = spn;
    long exp;
    int r = AcquireCredentialsHandleW(null, "Kerberos", OUTBOUND, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, ref cred, out exp);
    if (r != OK) throw new Exception("No Windows Kerberos credentials (" + Hex(r) + ")");
    haveCred = true;
    return Step(null);
  }

  // Returns "C:" (more to do) or "D:" (done) followed by the base64 output token.
  public static string Step(string inB64) {
    SecBuffer outBuf = new SecBuffer { cbBuffer = 0, BufferType = TOKEN, pvBuffer = IntPtr.Zero };
    IntPtr outPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SecBuffer)));
    IntPtr inPtr = IntPtr.Zero, inData = IntPtr.Zero;
    try {
      Marshal.StructureToPtr(outBuf, outPtr, false);
      SecBufferDesc output = new SecBufferDesc { ulVersion = 0, cBuffers = 1, pBuffers = outPtr };
      int attrs; long exp; int r;
      if (!haveCtx) {
        r = InitializeSecurityContextW(ref cred, IntPtr.Zero, target, REQ, 0, NATIVE, IntPtr.Zero, 0, ref ctx, ref output, out attrs, out exp);
      } else {
        byte[] tok = Convert.FromBase64String(inB64 ?? "");
        inData = Marshal.AllocHGlobal(Math.Max(1, tok.Length));
        Marshal.Copy(tok, 0, inData, tok.Length);
        SecBuffer inBuf = new SecBuffer { cbBuffer = tok.Length, BufferType = TOKEN, pvBuffer = inData };
        inPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SecBuffer)));
        Marshal.StructureToPtr(inBuf, inPtr, false);
        SecBufferDesc input = new SecBufferDesc { ulVersion = 0, cBuffers = 1, pBuffers = inPtr };
        SecHandle cur = ctx;
        r = InitializeSecurityContextNext(ref cred, ref cur, target, REQ, 0, NATIVE, ref input, 0, ref ctx, ref output, out attrs, out exp);
      }
      if (r != OK && r != CONTINUE) throw new Exception("Windows could not start Kerberos for " + target + " (" + Hex(r) + ")");
      haveCtx = true;
      SecBuffer got = (SecBuffer)Marshal.PtrToStructure(outPtr, typeof(SecBuffer));
      string b64 = "";
      if (got.cbBuffer > 0 && got.pvBuffer != IntPtr.Zero) {
        byte[] o = new byte[got.cbBuffer];
        Marshal.Copy(got.pvBuffer, o, 0, got.cbBuffer);
        FreeContextBuffer(got.pvBuffer);
        b64 = Convert.ToBase64String(o);
      }
      return (r == CONTINUE ? "C:" : "D:") + b64;
    } finally {
      Marshal.FreeHGlobal(outPtr);
      if (inPtr != IntPtr.Zero) Marshal.FreeHGlobal(inPtr);
      if (inData != IntPtr.Zero) Marshal.FreeHGlobal(inData);
    }
  }

  public static string Mic(string dataB64) {
    Sizes sizes;
    int r = QueryContextAttributesW(ref ctx, 0, out sizes);
    if (r != OK) throw new Exception("Could not read the Kerberos context (" + Hex(r) + ")");
    byte[] data = Convert.FromBase64String(dataB64);
    IntPtr d = Marshal.AllocHGlobal(Math.Max(1, data.Length));
    IntPtr s = Marshal.AllocHGlobal(Math.Max(1, sizes.cbMaxSignature));
    IntPtr bufs = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SecBuffer)) * 2);
    try {
      Marshal.Copy(data, 0, d, data.Length);
      Marshal.StructureToPtr(new SecBuffer { cbBuffer = data.Length, BufferType = DATA, pvBuffer = d }, bufs, false);
      IntPtr second = new IntPtr(bufs.ToInt64() + Marshal.SizeOf(typeof(SecBuffer)));
      Marshal.StructureToPtr(new SecBuffer { cbBuffer = sizes.cbMaxSignature, BufferType = TOKEN, pvBuffer = s }, second, false);
      SecBufferDesc desc = new SecBufferDesc { ulVersion = 0, cBuffers = 2, pBuffers = bufs };
      r = MakeSignature(ref ctx, 0, ref desc, 0);
      if (r != OK) throw new Exception("Windows could not sign the Kerberos check (" + Hex(r) + ")");
      SecBuffer sig = (SecBuffer)Marshal.PtrToStructure(second, typeof(SecBuffer));
      byte[] o = new byte[sig.cbBuffer];
      Marshal.Copy(s, o, 0, sig.cbBuffer);
      return Convert.ToBase64String(o);
    } finally {
      Marshal.FreeHGlobal(d); Marshal.FreeHGlobal(s); Marshal.FreeHGlobal(bufs);
    }
  }

  public static void Close() {
    if (haveCtx) { DeleteSecurityContext(ref ctx); haveCtx = false; }
    if (haveCred) { FreeCredentialsHandle(ref cred); haveCred = false; }
  }
}
'@
[Console]::Out.WriteLine('{"ready":true}')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $m = ConvertFrom-Json $line
    switch ($m.op) {
      'init' { $v = [SkrtSspi]::Init([string]$m.target) }
      'step' { $v = [SkrtSspi]::Step([string]$m.token) }
      'mic' { $v = [SkrtSspi]::Mic([string]$m.data) }
      'close' { [SkrtSspi]::Close(); exit 0 }
    }
    [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ value = $v }))
  } catch {
    $msg = $_.Exception.Message
    if ($_.Exception.InnerException) { $msg = $_.Exception.InnerException.Message }
    [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ error = $msg }))
  }
}
`;

type Reply = { ready?: boolean; value?: string; error?: string };

/** One Kerberos security context in a helper process. Close it when done. */
export class SspiContext {
  private queue: ((r: Reply) => void)[] = [];
  private buf = '';
  private exited: string | null = null;
  private pendingToken: Buffer | null = null;
  complete = false;

  private constructor(private readonly child: ChildProcess) {
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => {
      this.buf += d;
      let n: number;
      while ((n = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, n).trim();
        this.buf = this.buf.slice(n + 1);
        if (!line.startsWith('{')) continue;
        let r: Reply;
        try { r = JSON.parse(line) as Reply; } catch { continue; }
        this.queue.shift()?.(r);
      }
    });
    let stderr = '';
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (d: string) => { stderr = (stderr + d).slice(-1000); });
    const gone = (why: string) => {
      this.exited ??= why;
      for (const w of this.queue.splice(0)) w({ error: this.exited });
    };
    child.on('error', (e) => gone(`Could not start Windows PowerShell: ${e.message}`));
    child.on('close', () => gone(stderr.trim().split('\n').pop() || 'The Windows Kerberos helper stopped.'));
    child.stdin!.on('error', () => undefined);
  }

  private request(msg: object | null): Promise<string> {
    return new Promise((resolve, reject) => {
      if (this.exited) return reject(new Error(this.exited));
      this.queue.push((r) => (r.error ? reject(new Error(r.error)) : resolve(r.value ?? '')));
      if (msg) this.child.stdin!.write(JSON.stringify(msg) + '\n');
    });
  }

  private take(v: string): Buffer {
    this.complete = v.startsWith('D:');
    return Buffer.from(v.slice(2), 'base64');
  }

  /**
   * Starts a context for a service principal such as host/server.example.com and makes the first
   * token, so a missing domain logon shows up before the login method is chosen.
   */
  static async start(target: string, helper?: { command: string; args: string[] }): Promise<SspiContext> {
    const encoded = Buffer.from(SSPI_HELPER, 'utf16le').toString('base64');
    const command = helper?.command ?? 'powershell.exe';
    const args = helper?.args ?? ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded];
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const ctx = new SspiContext(child);
    try {
      await ctx.request(null); // {"ready":true} once the helper has compiled
      ctx.pendingToken = ctx.take(await ctx.request({ op: 'init', target }));
    } catch (err) {
      ctx.close();
      throw err;
    }
    return ctx;
  }

  /** GSS-API style step: null for the first token, then each token from the server. */
  async step(token: Buffer | null): Promise<Buffer | null> {
    if (token === null) {
      const t = this.pendingToken;
      this.pendingToken = null;
      return t && t.length ? t : null;
    }
    const out = this.take(await this.request({ op: 'step', token: token.toString('base64') }));
    return out.length ? out : null;
  }

  async getMic(data: Buffer): Promise<Buffer> {
    return Buffer.from(await this.request({ op: 'mic', data: data.toString('base64') }), 'base64');
  }

  close(): void {
    if (this.exited) return;
    try { this.child.stdin!.write('{"op":"close"}\n'); this.child.stdin!.end(); } catch { /* already gone */ }
    setTimeout(() => { if (!this.exited) this.child.kill(); }, 2000).unref();
  }
}
