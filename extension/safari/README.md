# Safari 16.4+ packaging

On macOS with Xcode and its command-line tools selected, from the repository root:

```
node extension/scripts/build.mjs
xcrun safari-web-extension-converter extension/dist/safari \
  --project-location extension/safari/build \
  --app-name Vigil --bundle-identifier org.vigil.browser \
  --swift --macos-only --no-open
open extension/safari/build/Vigil/Vigil.xcodeproj
```

In Xcode select your signing team for the app and extension targets, select the
Vigil macOS scheme, then Product → Run. Enable Vigil in Safari → Settings →
Extensions and grant website access. For unsigned local testing enable Safari's
Develop menu and Develop → Allow Unsigned Extensions; release distribution needs
Apple signing. Set the deployment target appropriate for Safari 16.4+.

The manifest uses an MV3 module service worker with `persistent: false`. Safari
can unload it; state is restored from extension storage and persistent DNR rules.
The flag documents nonpersistent behavior (some converter versions ignore it for
service workers). Review converter warnings with your installed Xcode version.
The shared API shim uses Safari's Promise-based `browser` API. The DNR type list
omits `csp_report` for Safari compatibility.

Safari does not launch Chrome/Firefox native messaging JSON manifests. Its native
messages go through the containing app's SafariWebExtensionHandler. This build
uses authenticated loopback HTTP directly on macOS, with token pairing in Settings;
it does not claim a Node host is a Safari app extension. To add a native transport,
the containing app must implement the read-only `{policy, token?}` protocol via
Apple's handler and app-group storage. The desktop installer is for Chromium and
Firefox only. On iOS, loopback points at the iOS device, not a desktop Vigil server.

Packaging reference: https://developer.apple.com/documentation/safariservices/converting-a-web-extension-for-safari
Native messaging: https://developer.apple.com/documentation/safariservices/messaging-between-the-app-and-javascript-in-a-safari-web-extension
Actual Xcode conversion and Safari execution must be checked on macOS.
