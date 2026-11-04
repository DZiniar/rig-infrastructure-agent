{ pkgs ? import <nixpkgs> { } }:

let
  # Electron ships prebuilt binaries that expect a regular FHS library set.
  # On NixOS these libraries are not on the default loader path, so expose
  # them while the dev shell is active. Not needed on macOS or Windows.
  libs = with pkgs; [
    glib
    nss
    nspr
    gtk3
    cups
    dbus
    alsa-lib
    at-spi2-atk
    at-spi2-core
    cairo
    pango
    libdrm
    libxkbcommon
    mesa
    systemd
    expat
    libgbm
    xorg.libX11
    xorg.libXcomposite
    xorg.libXdamage
    xorg.libXext
    xorg.libXfixes
    xorg.libXrandr
    xorg.libxcb
    xorg.libxshmfence
  ];
in
pkgs.mkShell {
  buildInputs = libs;

  shellHook = ''
    export LD_LIBRARY_PATH=${pkgs.lib.makeLibraryPath libs}:$LD_LIBRARY_PATH
  '';
}
