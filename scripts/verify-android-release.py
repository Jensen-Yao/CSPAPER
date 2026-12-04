"""Verify the offline reader assets and the public signing identity in a release APK."""
import argparse
import hashlib
import re
import ssl
import subprocess
from pathlib import Path
from zipfile import ZipFile


MOBILE = Path(__file__).resolve().parents[1] / "mobile"
OFFICIAL_CERT = "389ccf37f5f6d83d10ecdc750290bcbc14afe91dd93dd01cb57ed0db29de5036"


def verify_assets(apk):
    required = ("index.html", "offline.js", "vendor/pdf.min.js", "vendor/pdf.worker.min.js",
                "typefaces/fonts.css")
    for name in required:
        if not (MOBILE / name).is_file():
            raise ValueError(f"Missing mobile source: {name}")
    files = [MOBILE / name for name in required[:2]]
    for folder in ("vendor", "typefaces"):
        files.extend(path for path in (MOBILE / folder).rglob("*") if path.is_file())
    with ZipFile(apk) as archive:
        expected = {"assets/www/" + path.relative_to(MOBILE).as_posix(): path for path in files}
        members = [name for name in archive.namelist() if name.startswith("assets/www/") and not name.endswith("/")]
        if sorted(members) != sorted(expected):
            raise ValueError(f"Unexpected APK assets (missing, extra, or duplicated): {members}")
        for name, source in expected.items():
            if archive.read(name) != source.read_bytes():
                raise ValueError(f"Packaged asset differs from source: {name}")
    print(f"Verified {len(files)} mobile assets", flush=True)


def verify_certificate(apk, apksigner):
    # PEM output is independent of how a build-tools version labels a signer in its summary.
    result = subprocess.run([str(apksigner), "verify", "--verbose", "--print-certs-pem", str(apk)],
                            capture_output=True, text=True)
    if result.returncode:
        raise ValueError(f"APK signature verification failed:\n{result.stdout}\n{result.stderr}")
    certificates = re.findall(r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----",
                              result.stdout, re.DOTALL)
    fingerprints = [hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert)).hexdigest() for cert in certificates]
    print(f"Verified APK signer SHA-256: {fingerprints}", flush=True)
    if fingerprints != [OFFICIAL_CERT]:
        raise ValueError("The APK must be signed by the same certificate as the official v0.25.1 APK")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("apksigner", type=Path)
    args = parser.parse_args()
    verify_assets(args.apk)
    verify_certificate(args.apk, args.apksigner)
