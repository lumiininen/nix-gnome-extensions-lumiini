{ lib
, stdenv
, fetchFromGitHub
, glib
, gettext
}:

let
  extensionUuid = "auto-power-profile@dmy3k.github.io";
in
stdenv.mkDerivation {
  pname = "gnome-shell-extension-auto-power-profile";
  version = "34-unstable-2026-10-08";

  src = fetchFromGitHub {
    owner = "dmy3k";
    repo = "auto-power-profile";
    rev = "72775c803e26360b898224f40ab67dc268256074";
    hash = "sha256-V7uRRr3gik70AZyQzlr4Cl1t4BTCBpC29pqF88JKLis=";
  };

  nativeBuildInputs = [
    glib
    gettext
  ];

  buildPhase = ''
    runHook preBuild
    glib-compile-schemas schemas
    for po in po/*.po; do
      lang=$(basename "$po" .po)
      mkdir -p "locale/$lang/LC_MESSAGES"
      msgfmt -c -o "locale/$lang/LC_MESSAGES/org.gnome.shell.extensions.auto-power-profile.mo" "$po"
    done
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    local extDir="$out/share/gnome-shell/extensions/${extensionUuid}"
    mkdir -p "$extDir"
    cp -r LICENSE extension.js prefs.js metadata.json lib ui schemas locale "$extDir/"
    runHook postInstall
  '';

  passthru = {
    inherit extensionUuid;
    extensionPortalSlug = "auto-power-profile";
  };

  meta = {
    description = "Automatically switch between power profiles based on power supply and battery status";
    homepage = "https://github.com/dmy3k/auto-power-profile";
    license = lib.licenses.gpl3Plus;
    platforms = lib.platforms.linux;
  };
}
