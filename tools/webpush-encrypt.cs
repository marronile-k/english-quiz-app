// Web プッシュの中身の暗号化（RFC 8291 / RFC 8188 の aes128gcm）。send-push.ps1 が Add-Type で読み込む。
// Windows PowerShell 5.1（.NET Framework 4.8）には AES-GCM がないので、GCM だけ AES（ECB）から組み立てる。
// 正しさは tools/test-webpush.ps1（RFC 8291 付録 A の例と同じ結果になるか）で確かめる。
using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;

public static class WebPushCrypto
{
    // plaintext を、スマホの登録（uaPublic＝p256dh の65バイト、authSecret＝auth の16バイト）に向けて暗号化し、
    // そのまま POST の本文にできる形（ヘッダー＋暗号文）で返す。
    // asPrivate・asPublic・salt は試験用（RFC の例と同じ値で計算する）。ふだんは null で、毎回新しく作る。
    public static byte[] Encrypt(byte[] plaintext, byte[] uaPublic, byte[] authSecret,
                                 byte[] asPrivate, byte[] asPublic, byte[] salt)
    {
        if (uaPublic == null || uaPublic.Length != 65 || uaPublic[0] != 4) throw new ArgumentException("p256dh の形が違う");
        if (authSecret == null || authSecret.Length != 16) throw new ArgumentException("auth の形が違う");
        ECCurve curve = ECCurve.NamedCurves.nistP256;

        ECDiffieHellman asKey;
        if (asPrivate == null)
        {
            asKey = ECDiffieHellman.Create(curve);
        }
        else
        {
            ECParameters p = new ECParameters();
            p.Curve = curve;
            p.D = asPrivate;
            ECPoint q = new ECPoint();
            q.X = Slice(asPublic, 1, 32);
            q.Y = Slice(asPublic, 33, 32);
            p.Q = q;
            asKey = ECDiffieHellman.Create(p);
        }
        if (salt == null)
        {
            salt = new byte[16];
            using (RandomNumberGenerator rng = RandomNumberGenerator.Create()) rng.GetBytes(salt);
        }

        using (asKey)
        {
            ECParameters mine = asKey.ExportParameters(false);
            byte[] asPub = Concat(new byte[] { 4 }, mine.Q.X, mine.Q.Y);

            ECParameters up = new ECParameters();
            up.Curve = curve;
            ECPoint uq = new ECPoint();
            uq.X = Slice(uaPublic, 1, 32);
            uq.Y = Slice(uaPublic, 33, 32);
            up.Q = uq;
            byte[] prkKey;
            using (ECDiffieHellman ua = ECDiffieHellman.Create(up))
            {
                // HMAC-SHA256(auth, ECDH の共有値) ＝ HKDF の抽出の段（RFC 8291 3.3）
                prkKey = asKey.DeriveKeyFromHmac(ua.PublicKey, HashAlgorithmName.SHA256, authSecret);
            }

            byte[] keyInfo = Concat(Ascii("WebPush: info"), new byte[] { 0 }, uaPublic, asPub);
            byte[] ikm = Hmac(prkKey, Concat(keyInfo, new byte[] { 1 }));
            byte[] prk = Hmac(salt, ikm);
            byte[] cek = Slice(Hmac(prk, Concat(Ascii("Content-Encoding: aes128gcm"), new byte[] { 0, 1 })), 0, 16);
            byte[] nonce = Slice(Hmac(prk, Concat(Ascii("Content-Encoding: nonce"), new byte[] { 0, 1 })), 0, 12);

            byte[] record = Concat(plaintext, new byte[] { 2 }); // 2 ＝ 最後のレコードの印（詰め物なし）
            byte[] sealedRecord = AesGcmEncrypt(cek, nonce, record);

            // ヘッダー：salt(16) | レコードの大きさ 4096 (4) | 鍵の長さ 65 (1) | 送り手の公開鍵 (65)
            byte[] header = Concat(salt, new byte[] { 0, 0, 0x10, 0 }, new byte[] { 65 }, asPub);
            return Concat(header, sealedRecord);
        }
    }

    // AES-128-GCM（IV 12バイト、追加データなし）。暗号文の後ろに16バイトのタグを付けて返す
    public static byte[] AesGcmEncrypt(byte[] key, byte[] iv, byte[] pt)
    {
        using (AesManaged aes = new AesManaged())
        {
            aes.Mode = CipherMode.ECB;
            aes.Padding = PaddingMode.None;
            aes.Key = key;
            using (ICryptoTransform enc = aes.CreateEncryptor())
            {
                byte[] h = new byte[16];
                enc.TransformBlock(new byte[16], 0, 16, h, 0);
                byte[] j0 = new byte[16];
                Array.Copy(iv, j0, 12);
                j0[15] = 1;

                byte[] ct = new byte[pt.Length];
                byte[] ctr = (byte[])j0.Clone();
                byte[] ks = new byte[16];
                for (int i = 0; i < pt.Length; i += 16)
                {
                    Inc32(ctr);
                    enc.TransformBlock(ctr, 0, 16, ks, 0);
                    int n = Math.Min(16, pt.Length - i);
                    for (int k = 0; k < n; k++) ct[i + k] = (byte)(pt[i + k] ^ ks[k]);
                }

                byte[] y = new byte[16];
                for (int i = 0; i < ct.Length; i += 16)
                {
                    int n = Math.Min(16, ct.Length - i);
                    for (int k = 0; k < n; k++) y[k] ^= ct[i + k];
                    y = GfMul(y, h);
                }
                long bits = (long)ct.Length * 8; // 追加データの長さは0
                for (int k = 0; k < 8; k++) y[15 - k] ^= (byte)(bits >> (8 * k));
                y = GfMul(y, h);

                byte[] ekj0 = new byte[16];
                enc.TransformBlock(j0, 0, 16, ekj0, 0);
                for (int k = 0; k < 16; k++) y[k] ^= ekj0[k];
                return Concat(ct, y);
            }
        }
    }

    // GF(2^128) の掛け算（NIST SP 800-38D のアルゴリズム1）
    static byte[] GfMul(byte[] x, byte[] h)
    {
        byte[] z = new byte[16];
        byte[] v = (byte[])h.Clone();
        for (int i = 0; i < 128; i++)
        {
            if (((x[i / 8] >> (7 - (i % 8))) & 1) == 1)
                for (int k = 0; k < 16; k++) z[k] ^= v[k];
            bool lsb = (v[15] & 1) == 1;
            for (int k = 15; k > 0; k--) v[k] = (byte)((v[k] >> 1) | (v[k - 1] << 7));
            v[0] = (byte)(v[0] >> 1);
            if (lsb) v[0] ^= 0xE1;
        }
        return z;
    }

    static void Inc32(byte[] c)
    {
        for (int k = 15; k >= 12; k--) { if (++c[k] != 0) break; }
    }

    static byte[] Hmac(byte[] key, byte[] data)
    {
        using (HMACSHA256 m = new HMACSHA256(key)) return m.ComputeHash(data);
    }

    static byte[] Ascii(string s) { return Encoding.ASCII.GetBytes(s); }

    static byte[] Slice(byte[] b, int start, int n)
    {
        byte[] r = new byte[n];
        Array.Copy(b, start, r, 0, n);
        return r;
    }

    static byte[] Concat(params byte[][] parts)
    {
        using (MemoryStream ms = new MemoryStream())
        {
            foreach (byte[] p in parts) ms.Write(p, 0, p.Length);
            return ms.ToArray();
        }
    }
}
