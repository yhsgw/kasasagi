// bin/kasasagi.js から、版を確かめたあとで読み込む。name は command か server
module.exports = (name) => {
  import(`./${name}.mjs`).catch((e) => {
    const broken = e.code === "ERR_MODULE_NOT_FOUND" || e instanceof SyntaxError;
    console.error(
      broken
        ? "kasasagi のファイルが欠けているか、壊れています。入れ直してください"
        : `思わぬ失敗で終わりました(${e.code ?? e.name})`,
    );
    // 1 は「違いがある」の意味なので、2 で終わる
    process.exit(2);
  });
};
