#!/usr/bin/env node
// Generates a fresh Ed25519 keypair for the signed update manifest pipeline
// (Phase 13.09). Prints the public key for KESTREL_UPDATE_PUBLIC_KEY /
// UPDATE_PUBLIC_KEY and the private key for the UPDATE_SIGNING_KEY CI secret.
// Never commit the private key.
import crypto from "node:crypto";

const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const publicDer = publicKey.export({ format: "der", type: "spki" });
const privateDer = privateKey.export({ format: "der", type: "pkcs8" });
const rawPublic = publicDer.subarray(publicDer.length - 32);

console.log("Ed25519 update signing keypair generated.");
console.log("");
console.log("Public key (build env KESTREL_UPDATE_PUBLIC_KEY / secret UPDATE_PUBLIC_KEY):");
console.log(rawPublic.toString("base64"));
console.log("");
console.log("Private key (CI secret UPDATE_SIGNING_KEY; keep secret, never commit):");
console.log(privateDer.toString("base64"));
console.log("");
console.log("Store both as GitHub Actions secrets, then build with UPDATE_PUBLIC_KEY exported so");
console.log("KESTREL_UPDATE_PUBLIC_KEY is compiled in, and run scripts/update-manifest.mjs");
console.log("with UPDATE_SIGNING_KEY in the release publish job.");
