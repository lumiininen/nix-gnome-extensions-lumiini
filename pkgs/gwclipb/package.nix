{ lib
, stdenv
, glib
}:

let
  extensionUuid = "gwclipb@lumiini.github.io";
in
stdenv.mkDerivation {
  pname = "gnome-shell-extension-gwclipb";
  version = "50.0.0";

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
    extensionPortalSlug = "gwclipb";
  };

  meta = {
    description = "Windows 11-inspired clipboard history, emoji, and special characters popup styled in GTK4/Adwaita for GNOME Shell 50";
    homepage = "https://github.com/lumiininen/nix-gnome-extensions-lumiini";
    license = lib.licenses.gpl3Plus;
    platforms = lib.platforms.linux;
  };
}
