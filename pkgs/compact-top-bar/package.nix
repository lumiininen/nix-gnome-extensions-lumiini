{ lib
, stdenv
, fetchFromGitHub
, glib
}:

let
  extensionUuid = "gnome-compact-top-bar@metehan-arslan.github.io";
in
stdenv.mkDerivation {
  pname = "gnome-shell-extension-compact-top-bar";
  version = "13-unstable-2026-11-11";

  src = fetchFromGitHub {
    owner = "metehan-arslan";
    repo = "gnome-compact-top-bar";
    rev = "348354198afd2731da22fc95e31ce67987867dcc";
    hash = "sha256-2J2jj1nTPR1VRCMxZduuE2p50LsIYLgErPW7rYQY8Xw=";
  };

  nativeBuildInputs = [ glib ];

  buildPhase = ''
    runHook preBuild
    glib-compile-schemas gnome-compact-top-bar@metehan-arslan.github.io/schemas
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    local extDir="$out/share/gnome-shell/extensions/${extensionUuid}"
    mkdir -p "$extDir"
    cp -r gnome-compact-top-bar@metehan-arslan.github.io/. "$extDir/"
    install -Dm644 LICENSE "$extDir/LICENSE"
    runHook postInstall
  '';

  passthru = {
    inherit extensionUuid;
    extensionPortalSlug = "compact-top-bar";
  };

  meta = {
    description = "Adds transparency effects and slims the GNOME Shell top bar for more space";
    homepage = "https://github.com/metehan-arslan/gnome-compact-top-bar";
    license = lib.licenses.mit;
    platforms = lib.platforms.linux;
  };
}
