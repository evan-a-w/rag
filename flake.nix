{
  description = "Rag programmable workbook";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    stag.url = "github:evan-a-w/stag";
    sink = {
      url = "github:evan-a-w/sink";
      flake = false;
    };
    stdlib = {
      url = "github:evan-a-w/stag-stdlib";
      flake = false;
    };
    web = {
      url = "github:evan-a-w/stag-web";
      flake = false;
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      stag,
      sink,
      stdlib,
      web,
    }:
    stag.inputs.flake-utils.lib.eachSystem [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" ] (
      system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        compilerPkgs = stag.inputs.nixpkgs.legacyPackages.${system};
        compiler = compilerPkgs.stdenv.mkDerivation {
          pname = "stag-tools";
          version = stag.shortRev or "dev";
          src = stag;
          inherit (stag.devShells.${system}.default) nativeBuildInputs buildInputs;
          buildPhase = ''
            runHook preBuild
            dune build -j "$NIX_BUILD_CORES" bin/stag_build/main.exe bin/stag/main.exe
            runHook postBuild
          '';
          installPhase = ''
            install -Dm755 _build/default/bin/stag_build/main.exe "$out/bin/stag-build"
            install -Dm755 _build/default/bin/stag/main.exe "$out/bin/stag"
          '';
        };
        env = {
          STAG_BUILD = "${compiler}/bin/stag-build";
          STAG_ROOT = stag.outPath;
          SINK = "${sink}/sink";
          STDLIB = stdlib.outPath;
          STAG_WEB = web.outPath;
        };
        nodejs = pkgs.nodejs_24;
        rag = pkgs.buildNpmPackage {
          pname = "rag";
          version = self.shortRev or "dev";
          src = ./.;
          inherit nodejs env;
          npmDepsHash = "sha256-6rLMmWRJDFPY5B2LtVzNhz88L/oRSPGTU2+pAh6u+Uk=";
          npmFlags = [ "--ignore-scripts" ];
          nativeBuildInputs = [
            pkgs.gitMinimal
            pkgs.makeWrapper
            pkgs.clang
          ];
          buildPhase = ''
            runHook preBuild
            # The Nix npm hook has already installed the locked dependencies.
            touch node_modules/.rag-installed
            make web worker-native
            runHook postBuild
          '';
          doCheck = true;
          __darwinAllowLocalNetworking = true;
          checkPhase = ''
            runHook preCheck
            RAG_LSP=${compiler}/bin/stag npm test
            runHook postCheck
          '';
          installPhase = ''
            runHook preInstall
            npm prune --offline --omit=dev --ignore-scripts
            app="$out/share/rag"
            mkdir -p "$app/vendor" "$out/bin"
            cp -R archive backend core frontend storage node_modules package.json "$app/"
            cp ${
              pkgs.writeText "rag-build.json" (
                builtins.toJSON {
                  rag = self.rev or "unversioned";
                  source = self.narHash;
                  lock = builtins.hashFile "sha256" ./flake.lock;
                  stag = stag.rev or "local";
                  sink = sink.rev or "local";
                  stdlib = stdlib.rev or "local";
                  web = web.rev or "local";
                  inherit system;
                }
              )
            } "$app/archive/build.json"
            makeWrapper ${nodejs}/bin/node "$out/bin/rag-publish" \
              --prefix PATH : ${
                pkgs.lib.makeBinPath [
                  pkgs.gitMinimal
                  pkgs.openssh
                ]
              } \
              --add-flags "$app/archive/git.mjs"
            cp -R vendor/{editor,web,offline.js} "$app/vendor/"
            makeWrapper ${nodejs}/bin/node "$out/bin/rag" --add-flags "$app/backend/main.mjs"
            makeWrapper ${nodejs}/bin/node "$out/bin/rag-snapshot" --add-flags "$app/storage/snapshot.mjs"
            runHook postInstall
          '';
          meta.mainProgram = "rag";
        };
      in
      {
        packages = {
          inherit compiler rag;
          default = rag;
        };
        checks.default = rag;
        devShells.default = pkgs.mkShell (
          env
          // {
            packages = [
              compiler
              nodejs
              pkgs.gnumake
              pkgs.clang
            ];
          }
        );
      }
    );
}
