import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const b64 = (text) => Buffer.from(text, "utf8").toString("base64");

/** A throwaway updater key whose output has the byte layout the Tauri CLI writes. */
export function minisignKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const id = randomBytes(8);
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const encoded = Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64");

  return {
    pubkey: b64(`untrusted comment: minisign public key\n${encoded}\n`),
    sign(data, { version, file = "bundle" } = {}) {
      const signature = sign(null, createHash("blake2b512").update(data).digest(), privateKey);
      const comment = `timestamp:1\tfile:${file}${version ? `\tversion:${version}` : ""}`;
      const global = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
      return b64(
        [
          "untrusted comment: signature from tauri secret key",
          Buffer.concat([Buffer.from("ED"), id, signature]).toString("base64"),
          `trusted comment: ${comment}`,
          global.toString("base64"),
          "",
        ].join("\n"),
      );
    },
  };
}
