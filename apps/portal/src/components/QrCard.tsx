import { useEffect, useState } from "react";
import QRCode from "qrcode";

interface Props {
  value: string;
  label: string;
  sublabel?: string;
}

export function QrCard({ value, label, sublabel }: Props) {
  const [dataUrl, setDataUrl] = useState<string>("");

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(value, { width: 132, margin: 1 })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl("");
      });
    return () => {
      active = false;
    };
  }, [value]);

  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, textAlign: "center", background: "#fff" }}>
      {dataUrl ? (
        <img src={dataUrl} alt={`QR code for ${label}`} style={{ width: 96, height: 96, display: "block", margin: "0 auto 6px" }} />
      ) : (
        <div style={{ width: 96, height: 96, margin: "0 auto 6px", background: "var(--surface-subtle)", borderRadius: 6 }} />
      )}
      <div style={{ fontWeight: 600, fontSize: 12 }}>{label}</div>
      {sublabel && <div className="mono" style={{ fontSize: 10.5, color: "var(--text-subtle)" }}>{sublabel}</div>}
    </div>
  );
}
