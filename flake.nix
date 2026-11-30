{
  description = "Nix packages for GNOME Shell extensions";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";
  };

  outputs = { self, nixpkgs }:
    let
      supportedSystems = [ "x86_64-linux" "aarch64-linux" ];
      forAllSystems = nixpkgs.lib.genAttrs supportedSystems;
      extensionNames = [
        "auto-power-profile"
        "better-gnome"
        "compact-top-bar"
        "gwclipb"
        "gwsnap"
        "hide-top-bar"
      ];
      mkExtensions = pkgs:
        nixpkgs.lib.genAttrs extensionNames (
          name: pkgs.callPackage ./pkgs/${name}/package.nix { }
        );
    in
    {
      packages = forAllSystems (
        system: mkExtensions nixpkgs.legacyPackages.${system}
      );

      checks = self.packages;

      overlays.default = final: prev: {
        gnomeExtensions = (prev.gnomeExtensions or { }) // (mkExtensions final);
      };
    };
}
