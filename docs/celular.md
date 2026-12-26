# Testar pelo celular

Com `npm run dev` rodando no PC, abra `http://<ip-do-pc>:3000` no celular, na mesma rede Wi-Fi. O endereço do servidor de sinalização sai do hostname da página (`<ip-do-pc>:4000`), então não há nada a configurar. Só não defina `VITE_SIGNAL_HOST` com `localhost`: o celular tentaria se conectar a ele mesmo.

## Limites do navegador

- **Celular não compartilha a tela.** O navegador do celular não oferece a captura (`getDisplayMedia`), e a interface esconde o botão.
- **Fora de HTTPS não há microfone, câmera nem captura de tela.** Isso vale ao abrir pelo IP, no celular ou no PC. Para transmitir, abra `http://localhost:3000` no próprio PC.
