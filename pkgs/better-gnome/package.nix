{ lib
, stdenv
, glib
}:

let
  extensionUuid = "better-gnome@lumiini.github.io";
in
stdenv.mkDerivation {
  pname = "gnome-shell-extension-better-gnome";
  version = "50.2.0";

  src = ./src;

  nativeBuildInputs = [ glib ];

  buildPhase = ''
    runHook preBuild
    glib-compile-schemas schemas
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    local extDir="$out/share/gnome-shell/extensions/${extensionUuid}"
    mkdir -p "$extDir"
    cp -r extension.js metadata.json prefs.js stylesheet.css schemas src "$extDir/"
    runHook postInstall
  '';

  passthru = {
    inherit extensionUuid;
    extensionPortalSlug = "better-gnome";
  };

  meta = {
    description = "Windows 11-inspired touchpad gestures and 2D thumbnail app switcher for GNOME Shell 50";
    homepage = "https://github.com/lumiininen/nix-gnome-extensions-lumiini";
    license = lib.licenses.gpl3Plus;
    platforms = lib.platforms.linux;
  };
}
