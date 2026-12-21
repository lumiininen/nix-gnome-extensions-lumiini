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
  version = "34-unstable-2026-12-16";

  src = fetchFromGitHub {
    owner = "dmy3k";
    repo = "auto-power-profile";
    rev = "aa50a9bc3e2111165e41bc1eb75d84c652a1ccf3";
    hash = "sha256-dQSGlmR1ImaAa8QQPZKhf3111vD2PaI0AT7kgWv+w7U=";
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
