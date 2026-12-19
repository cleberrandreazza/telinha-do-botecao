# POC de superfície nativa do player (Windows)

Esta prova é isolada e não substitui o PartyPlayer. Ela cria um controle Win32
filho da janela hospedeira do WebView2, coloca-o no fundo da ordem Z e tenta
tornar transparente o fundo padrão do controlador WebView2.

## Executar

1. Faça checkout de `feature/fix-geral` e execute o app em modo desktop.
2. Abra o DevTools da janela principal.
3. No console, execute:

```js
const { invoke } = await import('@tauri-apps/api/core');
await invoke('native_player_poc_start');
```

4. Para encerrar e restaurar o fundo padrão:

```js
await invoke('native_player_poc_stop');
```

O controle nativo usa `SS_BLACKRECT`; se a composição funcionar, a área
transparente do WebView2 deverá revelar um retângulo preto atrás da página.
O conteúdo HTML/CSS da aplicação também pode pintar fundos opacos; portanto,
este POC ainda não demonstra transparência seletiva da região do vídeo.

## Limitações conhecidas

- Windows somente.
- Não carrega libmpv e não toca mídia.
- A superfície ocupa a área cliente do host WebView2; ainda não acompanha
  exclusivamente o retângulo do vídeo.
- Não há sincronização automática de resize nesta primeira prova.
- O teste de transparência pode depender da composição efetiva do WebView2
  e dos fundos CSS da página.
- Não habilitar em produção nem considerar validado sem build Windows e
  inspeção visual local.

O player atual permanece inalterado. Se a prova não renderizar o retângulo,
encerre com `native_player_poc_stop` ou reinicie o app.
