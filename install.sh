#!/bin/bash
if [[ "$(readlink -f "$0")" != "$(readlink -f ~/config/install.sh)" ]]; then
  echo config needs to be installed in ~/config!
  exit 1
fi

# Files that get symlinked to home
HOME_FILES=(.ansi-colors .shellrc-common .tmux.conf .vimrc .vim .git_template .gitignore_global)

for file in "${HOME_FILES[@]}"; do
  if [[ -L ~/$file || ! -e ~/$file ]]; then
    # Re-point symlinks we own (this self-heals after ~/config is moved),
    # but never clobber a real file the user already has there.
    ln -sfnv ~/config/"$file" ~/"$file"
  else
    echo ~/"$file" already exists, omitting
  fi
done

mkdir -p ~/.config
if [[ -L ~/.config/nvim || ! -e ~/.config/nvim ]]; then
  # Re-point the symlink we own (self-heals the old ~/.config/nvim -> .vim link),
  # but never clobber a real directory the user already has there.
  ln -sfnv ~/config/nvim ~/.config/nvim
else
  echo ~/.config/nvim already exists, omitting
fi
if [[ ! -e ~/.config/starship.toml ]]; then
  ln -s ~/config/starship.toml ~/.config/starship.toml
fi
if [[ ! -e ~/.config/alacritty/alacritty.toml ]]; then
  mkdir -p ~/.config/alacritty
  ln -s ~/config/alacritty.toml ~/.config/alacritty/alacritty.toml
fi
if [[ ! -e ~/.config/ghostty/config ]]; then
  mkdir -p ~/.config/ghostty
  ln -s ~/config/ghostty-config ~/.config/ghostty/config
fi
# Hosts without ghostty (ssh targets, containers) lack its terminfo entry, and ncurses programs
# then refuse to start with TERM=xterm-ghostty.
if hash tic infocmp 2>/dev/null && ! infocmp xterm-ghostty >/dev/null 2>&1; then
  tic -x -o ~/.terminfo ~/config/terminfo/ghostty.terminfo || echo "tic failed for terminfo/ghostty.terminfo"
fi
if [[ ! -e ~/.config/helix/config.toml ]]; then
  mkdir -p ~/.config/helix
  ln -s ~/config/helix-config.toml ~/.config/helix/config.toml
fi
if [[ ! -e ~/.config/atuin/config.toml ]]; then
  mkdir -p ~/.config/atuin
  ln -s ~/config/atuin-config.toml ~/.config/atuin/config.toml
fi
if [[ ! -e ~/.config/tuicr/config.toml ]]; then
  mkdir -p ~/.config/tuicr
  ln -s ~/config/tuicr-config.toml ~/.config/tuicr/config.toml
fi
if [[ ! -e ~/.config/zellij/config.kdl ]]; then
  mkdir -p ~/.config/zellij
  ln -s ~/config/zellij-config.kdl ~/.config/zellij/config.kdl
fi

if [[ ! -e ~/.claude/CLAUDE.md ]]; then
  mkdir -p ~/.claude
  ln -s ~/config/INSTALL-AGENTS.md ~/.claude/CLAUDE.md
fi
for skill in planning exploration vcs code-style jj-megamerge notes skill-writing grilling; do
  if [[ ! -e ~/.claude/skills/$skill ]]; then
    mkdir -p ~/.claude/skills
    ln -s ~/config/pi/skills/$skill ~/.claude/skills/$skill
  fi
done
if [[ ! -e ~/.pi/agent/AGENTS.md ]]; then
  mkdir -p ~/.pi/agent
  ln -s ~/config/INSTALL-AGENTS.md ~/.pi/agent/AGENTS.md
fi
if [[ -L ~/.pi/agent/extensions || ! -e ~/.pi/agent/extensions ]]; then
  mkdir -p ~/.pi/agent
  ln -sfnv ~/config/pi/extensions ~/.pi/agent/extensions
fi
if [[ -L ~/.pi/agent/skills || ! -e ~/.pi/agent/skills ]]; then
  mkdir -p ~/.pi/agent
  ln -sfnv ~/config/pi/skills ~/.pi/agent/skills
fi
if [[ -L ~/.pi/agent/themes || ! -e ~/.pi/agent/themes ]]; then
  mkdir -p ~/.pi/agent
  ln -sfnv ~/config/pi/themes ~/.pi/agent/themes
fi
if [[ -L ~/.pi/agent/sandbox-profiles || ! -e ~/.pi/agent/sandbox-profiles ]]; then
  mkdir -p ~/.pi/agent
  ln -sfnv ~/config/pi/sandbox-profiles ~/.pi/agent/sandbox-profiles
fi
if [[ -L ~/.pi/agent/settings.json || ! -e ~/.pi/agent/settings.json ]]; then
  mkdir -p ~/.pi/agent
  ln -sfnv ~/config/pi/settings.json ~/.pi/agent/settings.json
fi
if [[ -L ~/.pi/agent/APPEND_SYSTEM.md || ! -e ~/.pi/agent/APPEND_SYSTEM.md ]]; then
  mkdir -p ~/.pi/agent
  ln -sfnv ~/config/pi/APPEND_SYSTEM.md ~/.pi/agent/APPEND_SYSTEM.md
fi
if [[ -L ~/.pi/agent/claude-bridge.json || ! -e ~/.pi/agent/claude-bridge.json ]]; then
  mkdir -p ~/.pi/agent
  ln -sfnv ~/config/pi/claude-bridge.json ~/.pi/agent/claude-bridge.json
fi
if [[ -L ~/.pi/agent/keybindings.json || ! -e ~/.pi/agent/keybindings.json ]]; then
  mkdir -p ~/.pi/agent
  ln -sfnv ~/config/pi/keybindings.json ~/.pi/agent/keybindings.json
fi
# pi keeps its npm packages in ~/.pi/agent/npm; linking the manifest and lockfile into the repo
# pins them, and `pi update --extensions` rewrites the repo files through the links.
mkdir -p ~/.pi/agent/npm
for file in package.json package-lock.json; do
  if [[ -L ~/.pi/agent/npm/${file} || ! -e ~/.pi/agent/npm/${file} ]]; then
    ln -sfnv ~/config/pi/npm/${file} ~/.pi/agent/npm/${file}
  fi
done
if [[ ! -d ~/.pi/agent/npm/node_modules ]]; then
  if hash npm 2>/dev/null; then
    (cd ~/.pi/agent/npm && npm ci) || echo "npm ci failed in ~/.pi/agent/npm"
  else
    echo "npm is missing, ~/.pi/agent/npm has no node_modules"
  fi
fi

platform_binaries=~/config/binaries/$(uname -s)/$(uname -m)
for tool in atuin bat crit gh jj jq starship tuicr zellij; do
  if [[ ! -x "${platform_binaries}/${tool}" ]]; then
    ~/config/binaries/download.sh || echo "binaries/download.sh failed, ${platform_binaries} is incomplete"
    break
  fi
done

# pi installs npm dependencies only for npm and git packages, not for local extension directories.
for package in ~/config/pi/extensions/*/package.json; do
  [[ -e "$package" ]] || continue
  extension=$(dirname "$package")
  [[ -d "${extension}/node_modules" ]] && continue
  if ! hash npm 2>/dev/null; then
    echo "npm is missing, ${extension} has no node_modules"
    continue
  fi
  (cd "$extension" && npm ci) || echo "npm ci failed in ${extension}"
done

if hash git 2>/dev/null; then
  git config --global init.templatedir "$HOME/.git_template"
  git config --global color.ui true
  if hash nvim 2>/dev/null; then
    git config --global core.editor nvim
  elif hash vim 2>/dev/null; then
    git config --global core.editor vim
  fi
  git config --global core.excludesfile ~/.gitignore_global
  git config --global transfer.fsckobjects true
  git config --global rerere.enabled true
  git config --global push.autoSetupRemote true
  git config --global init.defaultBranch main
  # https://blog.gitbutler.com/how-git-core-devs-configure-git/
  git config --global diff.algorithm histogram
  git config --global diff.colorMoved plain
  git config --global diff.renames true
  git config --global merge.conflictstyle zdiff3
fi

hash vim 2>/dev/null && vim +PlugInstall +qall
hash vim 2>/dev/null && vim +GitGutterEnable +qall
# `restore` installs the commits pinned in nvim/lazy-lock.json without rewriting it, so the
# clone stays clean and `git pull` keeps working on machines that only consume this repo.
hash nvim 2>/dev/null && nvim --headless "+Lazy! restore" +qa

echo "Enable the shell config by sourcing it from your shell rc:"
echo "  bash: add 'source ~/.shellrc-common' to ~/.bashrc"
echo "  zsh:  add 'source ~/.shellrc-common' to ~/.zshrc"
