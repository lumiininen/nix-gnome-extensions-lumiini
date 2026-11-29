{ lib
, stdenv
, fetchFromGitLab
, glib
, gettext
}:

let
  extensionUuid = "hidetopbar@mathieu.bidon.ca";
in
stdenv.mkDerivation {
  pname = "gnome-shell-extension-hide-top-bar";
  version = "0-unstable-2026-11-09";

  src = fetchFromGitLab {
    domain = "gitlab.gnome.org";
    owner = "tuxor1337";
    repo = "hidetopbar";
    rev = "835f343cb00b3af9242ad6581413339c2ba24399";
    hash = "sha256-Na/aT5bNzVmChnPuhirrXCEhRLL/LbxMx20XGWsa6eU=";
  };

  nativeBuildInputs = [
    glib
    gettext
  ];

  buildPhase = ''
    runHook preBuild
    glib-compile-schemas schemas
    for po in locale/*/LC_MESSAGES/*.po; do
      msgfmt -c -o "''${po%.po}.mo" "$po"
    done
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    local extDir="$out/share/gnome-shell/extensions/${extensionUuid}"
    mkdir -p "$extDir"
    cp -r COPYING.txt *.js metadata.json Settings.ui schemas "$extDir/"
    find locale -name '*.mo' -exec cp --parents {} "$extDir/" \;
    runHook postInstall
  '';

  passthru = {
    inherit extensionUuid;
    extensionPortalSlug = "hide-top-bar";
  };

  meta = {
    description = "Hides the GNOME Shell top bar, except in overview, with intellihide and mouse-hover support";
    homepage = "https://gitlab.gnome.org/tuxor1337/hidetopbar";
    license = lib.licenses.gpl3Plus;
    platforms = lib.platforms.linux;
  };
}
