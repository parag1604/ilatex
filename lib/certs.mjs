// Makes a small private certificate authority plus a server certificate signed
// by it, in the shape iOS requires before it will trust a site:
// SAN with the IPs/hostnames, extendedKeyUsage=serverAuth, validity <= 825 days.
// The CA is name-constrained to private addresses and this machine's names, so
// even if its key leaked it could not impersonate any public website.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ssl = (args, cwd) => execFileSync("openssl", args, { cwd, stdio: ["ignore", "ignore", "pipe"] });

export function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter((a) => a && a.family === "IPv4" && !a.internal && !a.address.startsWith("172.17."))
    .map((a) => a.address);
}

export function makeCerts(certDir, { newCa = false } = {}) {
  fs.mkdirSync(certDir, { recursive: true, mode: 0o700 });
  const caKey = path.join(certDir, "ca-key.pem");
  const caCrt = path.join(certDir, "ca.pem");
  const host = os.hostname();

  if (newCa || !fs.existsSync(caKey) || !fs.existsSync(caCrt)) {
    const caCnf = path.join(certDir, "ca.cnf");
    fs.writeFileSync(caCnf, [
      "[req]", "distinguished_name=dn", "prompt=no", "x509_extensions=v3", "[dn]", `CN=iLaTeX local CA (${host})`,
      "[v3]", "basicConstraints=critical,CA:TRUE,pathlen:0", "keyUsage=critical,keyCertSign,cRLSign",
      "subjectKeyIdentifier=hash",
      `nameConstraints=critical,permitted;IP:10.0.0.0/255.0.0.0,permitted;IP:100.64.0.0/255.192.0.0,permitted;IP:127.0.0.0/255.0.0.0,permitted;IP:192.168.0.0/255.255.0.0,permitted;DNS:localhost,permitted;DNS:${host}`,
      "",
    ].join("\n"));
    ssl(["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
      "-keyout", caKey, "-out", caCrt, "-days", "3650", "-config", caCnf], certDir);
    fs.chmodSync(caKey, 0o600);
    fs.rmSync(caCnf);
  }

  const key = path.join(certDir, "key.pem");
  const crt = path.join(certDir, "cert.pem");
  const csr = path.join(certDir, "server.csr");
  const ext = path.join(certDir, "server.ext");
  const sans = ["DNS:localhost", `DNS:${host}`, "IP:127.0.0.1", ...lanAddresses().map((ip) => `IP:${ip}`)];
  fs.writeFileSync(ext, [
    "basicConstraints=critical,CA:FALSE", "keyUsage=critical,digitalSignature", "extendedKeyUsage=serverAuth",
    `subjectAltName=${sans.join(",")}`, "authorityKeyIdentifier=keyid", "",
  ].join("\n"));
  ssl(["req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
    "-keyout", key, "-out", csr, "-subj", `/CN=${lanAddresses()[0] || host}`], certDir);
  ssl(["x509", "-req", "-in", csr, "-CA", caCrt, "-CAkey", caKey, "-CAcreateserial",
    "-out", crt, "-days", "825", "-sha256", "-extfile", ext], certDir);
  fs.chmodSync(key, 0o600);
  for (const f of [csr, ext, path.join(certDir, "ca.srl")]) fs.rmSync(f, { force: true });
  // Serve the chain (server cert + CA) so clients get the full path.
  fs.writeFileSync(path.join(certDir, "chain.pem"), fs.readFileSync(crt, "utf8") + fs.readFileSync(caCrt, "utf8"));
  return { sans, caCrt };
}
