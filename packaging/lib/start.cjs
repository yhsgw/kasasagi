// bin/kasasagi.js から、版を確かめたあとで読み込む。name は command か server
module.exports = (name) => {
  import(`./${name}.mjs`).catch((e) => {
    const broken = e.code === "ERR_MODULE_NOT_FOUND" || e instanceof SyntaxError;
    // 訳のファイルも読めないことがあるので、言語を選ばず、並べて出す
    console.error(
      broken
        ? "kasasagi のファイルが欠けているか、壊れています。入れ直してください\nSome files of kasasagi are missing or broken. Reinstall it"
        : `思わぬ失敗で終わりました(${e.code ?? e.name})\nStopped because of an unexpected error (${e.code ?? e.name})`,
    );
    // 1 は「違いがある」の意味なので、2 で終わる
    process.exit(2);
  });
};
