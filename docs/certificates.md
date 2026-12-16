# Certificates: the test server's, and what the school server needs

Written 2026-12-15. Nothing here has been tried on a real iPad, phone or Chromebook yet;
the steps are each system's documented ones and will be checked during the test
(`docs/plan.md`, "Web client", steps 4 and 5).

## What a self-signed certificate means

A certificate is the server's ID card: it proves to a device that it really is talking
to the school's chat server, and it lets the connection be encrypted. Websites use cards
signed by a handful of companies (certificate authorities) that every phone, tablet and
computer already trusts.

The test server signs its own card (`install.sh` makes it; so does `pim-dev`). No device
knows that signature, so:

- **The browser warns or refuses.** The page shows a full-screen "not private" warning,
  and the chat connection behind it (a WebSocket) can fail even if someone clicks past
  the warning. We don't want students learning to click past security warnings anyway.
- **Each device has to be told, by hand, to trust it**, using the certificate file
  (`/etc/prosody/certs/<domain>.crt` on the server; it's public, not a secret).
- **It's a powerful thing to install.** A device that trusts it treats it as a
  certificate authority: whoever has the test server's private key could make that device
  trust a fake version of *any* website. So: test devices only, the key never leaves the
  server, and remove the certificate from the devices when the test ends.

That is fine for a handful of test devices and not for a school of personal phones.

## Trusting it on test devices

The certificate already meets Apple's rules (at most 825 days, the server's name in it,
marked for server use), which iPads, iPhones and Macs check even for a trusted one.

| Device | How |
|---|---|
| **iPad / iPhone** (personal) | Send the `.crt` (AirDrop, email, or open it in Safari) → Settings shows "Profile Downloaded" → Install. Then **Settings → General → About → Certificate Trust Settings** → turn on full trust for it. Both steps are needed. |
| **iPad** (school-managed) | The device management system (MDM) pushes the certificate in a profile; it's trusted with no steps on the iPad. |
| **Android phone** | Settings → Security (or Security & privacy) → Encryption & credentials → Install a certificate → **CA certificate** (the menu names vary by maker; it can't be installed from the download prompt). Android then says the network may be monitored. Chrome trusts it; Firefox needs its "use third-party CA certificates" setting. |
| **Chromebook** (personal) | Settings → Privacy and security → Security → Manage certificates → Authorities → Import → tick **Trust this certificate for identifying websites**. |
| **Chromebook** (school-managed) | Usually blocked for the user; IT pushes it from the Google Admin console (Devices → Networks → Certificates, as a Chromebook certificate authority). |
| **Mac** | Open it in Keychain Access (System keychain) → set it to **Always Trust**. |
| **Windows** | Open it → Install Certificate → Local Machine → Trusted Root Certification Authorities. |

The device must also find the server by name: the school's internal DNS should answer
the test server's name (`install.sh --domain`). On a single test Mac, `/etc/hosts` works.

To undo: delete the profile (iPad, iPhone), the user credential (Android), the authority
(Chromebook), the keychain entry (Mac) or the root certificate (Windows).

## What the school server needs instead

1. **A real name under the school's own domain** (like `chat.<school domain>`), set up
   by IT in the school's DNS.
2. **A certificate from a public certificate authority for that name.** Then every iPad,
   phone, Chromebook and computer trusts it with no setup at all, and there's nothing
   powerful to install anywhere. Two usual ways:
   - **Let's Encrypt** (free). It checks the school controls the name. For a server only
     reachable inside the school, use its DNS check, which needs the school's DNS provider
     to allow automatic updates; for a server reachable from the internet, the simpler web
     check works.
   - **The school's existing certificate**, if it has one for its domain (for example a
     wildcard certificate IT already buys).
3. **Automatic renewal.** Public certificates are short-lived, and the limit keeps
   shrinking (under the CA/Browser Forum's rules: about 200 days now, 47 days by 2029;
   Let's Encrypt's last 90 days). Renewal must be automatic, with Prosody reloading the
   new certificate (`prosodyctl --root cert import`, run by the renewal tool's hook).
4. **Reachability is a separate decision.** A server only on the school network works
   on school Wi-Fi; students' phones at home need it reachable from the internet. Which
   one is leadership's call ("Decisions for leadership", item 2).

`install.sh` makes a self-signed certificate today. Using a public one on the school
server is the next install change once the server's name is decided.
