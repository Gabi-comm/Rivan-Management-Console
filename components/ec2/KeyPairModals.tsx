"use client";

import { useState } from "react";
import { Upload } from "lucide-react";
import type { CreatedKeyPair } from "@/lib/ec2-types";
import { ErrorAlert, Modal, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { downloadTextFile } from "./format";

export function CreateKeyPairModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (created: CreatedKeyPair, keyType: "rsa" | "ed25519") => void;
}) {
  const [name, setName] = useState("");
  const [keyType, setKeyType] = useState<"rsa" | "ed25519">("rsa");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setErrors({ name: "Enter a key pair name." });
      return;
    }
    setBusy(true);
    setErrors({});
    setError(null);
    const res = await send("/api/ec2/key-pairs", "POST", {
      mode: "create",
      name: trimmed,
      keyType,
    });
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? {});
      setError(res.error ?? "Couldn't create key pair.");
      return;
    }
    const data = res as Record<string, unknown>;
    const created: CreatedKeyPair = {
      id: String(data.id ?? ""),
      name: String(data.name ?? trimmed),
      fileName: String(data.fileName ?? `${trimmed}.pem`),
      privateKey: String(data.privateKey ?? ""),
    };
    if (created.privateKey) {
      downloadTextFile(created.fileName, created.privateKey);
    }
    onCreated(created, keyType);
    onClose();
  }

  return (
    <Modal
      title="Create key pair"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="create-key-pair-form" className={btnPrimary} disabled={busy}>
            {busy ? "Creating…" : "Create key pair"}
          </button>
        </>
      }
    >
      <form id="create-key-pair-form" onSubmit={submit} className="space-y-4">
        <ErrorAlert message={error} />
        <p className="text-sm text-[#414d5c]">
          Key pairs allow you to connect to your instance securely. Your browser will download the private key once it is created.
        </p>

        <label className="block text-sm">
          <span className="font-bold">Key pair name</span>
          <span className="block text-xs text-muted">Use up to 255 printable ASCII characters.</span>
          <input
            className={`${field} mt-1 ${errors.name ? fieldError : ""}`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="my-lab-key"
          />
          {errors.name && <span className="mt-1 block text-xs text-[#db0000]">{errors.name}</span>}
        </label>

        <fieldset className="text-sm">
          <legend className="font-bold">Key pair type</legend>
          <div className="mt-1.5 space-y-1.5">
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="radio"
                name="keyType"
                className="mt-1"
                checked={keyType === "rsa"}
                onChange={() => setKeyType("rsa")}
              />
              <span>
                RSA
                <span className="block text-xs text-muted">RSA encrypted private and public key pair (2048-bit).</span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="radio"
                name="keyType"
                className="mt-1"
                checked={keyType === "ed25519"}
                onChange={() => setKeyType("ed25519")}
              />
              <span>
                ED25519
                <span className="block text-xs text-muted">ED25519 encrypted private and public key pair (not supported for Windows).</span>
              </span>
            </label>
          </div>
        </fieldset>

        <fieldset className="text-sm">
          <legend className="font-bold">Private key file format</legend>
          <div className="mt-1.5">
            <label className="flex items-start gap-2">
              <input type="radio" name="keyFormat" className="mt-1" checked readOnly />
              <span>
                .pem
                <span className="block text-xs text-muted">For use with OpenSSH.</span>
              </span>
            </label>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}

export function ImportKeyPairModal({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (imported: { id: string; name: string }) => void;
}) {
  const [name, setName] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setPublicKey(text.trim());
      if (!name.trim()) {
        setName(file.name.replace(/\.pub$/i, ""));
      }
      setError(null);
    } catch {
      setError("Couldn't read the selected file.");
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const nextErrors: Record<string, string> = {};
    if (!name.trim()) nextErrors.name = "Enter a key pair name.";
    if (!publicKey.trim()) nextErrors.publicKey = "Paste or upload an OpenSSH public key.";
    if (Object.keys(nextErrors).length) {
      setErrors(nextErrors);
      return;
    }

    setBusy(true);
    setErrors({});
    setError(null);
    const res = await send("/api/ec2/key-pairs", "POST", {
      mode: "import",
      name: name.trim(),
      publicKey: publicKey.trim(),
    });
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? {});
      setError(res.error ?? "Couldn't import key pair.");
      return;
    }
    const data = res as Record<string, unknown>;
    onImported({ id: String(data.id ?? ""), name: String(data.name ?? name.trim()) });
    onClose();
  }

  return (
    <Modal
      title="Import key pair"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="import-key-pair-form" className={btnPrimary} disabled={busy}>
            {busy ? "Importing…" : "Import key pair"}
          </button>
        </>
      }
    >
      <form id="import-key-pair-form" onSubmit={submit} className="space-y-4">
        <ErrorAlert message={error} />
        <p className="text-sm text-[#414d5c]">
          Import an existing RSA or ED25519 public key generated with <code className="font-mono text-xs">ssh-keygen</code>.
        </p>

        <label className="block text-sm">
          <span className="font-bold">Name</span>
          <input
            className={`${field} mt-1 ${errors.name ? fieldError : ""}`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="my-imported-key"
          />
          {errors.name && <span className="mt-1 block text-xs text-[#db0000]">{errors.name}</span>}
        </label>

        <div className="text-sm">
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#424650] bg-white px-3 py-1.5 text-sm font-bold text-[#0f141a] hover:bg-[#f3f3f7]">
            <Upload size={14} aria-hidden />
            Browse .pub file
            <input type="file" accept=".pub,text/plain" onChange={onFile} className="sr-only" aria-label="Upload public key file" />
          </label>
        </div>

        <label className="block text-sm">
          <span className="font-bold">Public key contents</span>
          <textarea
            rows={5}
            className={`${field} mt-1 font-mono text-xs ${errors.publicKey ? fieldError : ""}`}
            value={publicKey}
            onChange={(e) => setPublicKey(e.target.value)}
            placeholder="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI... user@host"
          />
          {errors.publicKey && <span className="mt-1 block text-xs text-[#db0000]">{errors.publicKey}</span>}
        </label>
      </form>
    </Modal>
  );
}
