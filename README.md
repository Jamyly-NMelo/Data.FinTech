# Data.FinTech

Aplicação web React com API em Google Apps Script e persistência no Google Sheets.

## Arquitetura

```text
React -> /api (Cloudflare Pages Function) -> Google Apps Script -> Google Sheets
```

O frontend chama `/api` (`functions/api.js`), que acrescenta o `GATEWAY_SECRET` e guarda a sessão em um cookie HttpOnly. As ações são `auth.*` e `records.*` do Web App. O Apps Script autentica e autoriza cada operação antes de acessar as planilhas.

## Desenvolvimento local

Requisitos: Node.js compatível com Vite e npm.

```bash
npm install
cp .env.example .env.local
npm run dev
```

`npm run dev` serve apenas o frontend. Para testar com login e dados, crie um arquivo `.dev.vars` (não versionado) com `APPS_SCRIPT_URL` e `GATEWAY_SECRET` de um ambiente de teste e rode:

```bash
npm run build
npx wrangler pages dev dist
```

Configure `VITE_GOOGLE_CLIENT_ID` com o ID OAuth Web usado no login Google. `.env.local` é local e não deve ser commitado.
O domínio canônico do frontend é definido exclusivamente por `VITE_SITE_URL`. Em produção no Cloudflare Pages, use `https://data-fintech.pages.dev`; no desenvolvimento local, o canonical acompanha a origem local quando a variável não está configurada.

Comandos de verificação:

```bash
npm run lint
npm run build
node --test
```

## Implantar no Cloudflare Pages

Configure o comando de build como `npm run build`, o diretório de saída como `dist` e a variável de ambiente `VITE_SITE_URL` como `https://data-fintech.pages.dev`. O build de produção exige uma origem HTTPS válida; em desenvolvimento, o domínio canônico acompanha automaticamente a origem local.

Em **Settings → Variables and Secrets**, configure para a função `/api`:

- `GATEWAY_SECRET` (tipo **Secret**): o mesmo valor da propriedade `GATEWAY_SECRET` do Apps Script.
- `APPS_SCRIPT_URL`: URL `/exec` da implantação. Se ausente, a função usa `VITE_APPS_SCRIPT_URL`.

Depois de alterar variáveis, faça um novo deploy.

## Login Google

O frontend usa Google Identity Services e envia a credencial ao Apps Script pela ação `auth.googleLogin`. Configure o mesmo ID do cliente OAuth Web no frontend (`VITE_GOOGLE_CLIENT_ID`) e nas Script Properties (`GOOGLE_CLIENT_ID`).

No Google Cloud Console:

1. Configure a tela de consentimento OAuth.
2. Crie ou selecione um cliente OAuth do tipo **Aplicativo da Web**.
3. Em **Origens JavaScript autorizadas**, cadastre cada origem usada, incluindo a origem local exibida pelo servidor Vite e a origem de produção `https://data-fintech.pages.dev`. Informe apenas esquema, domínio e porta, sem caminho.
4. Use o ID do cliente OAuth Web nas configurações do frontend e do Apps Script. Este projeto usa Google Identity Services com callback de credencial, não um fluxo OAuth baseado em URL de redirecionamento.

## Configurar as propriedades do Apps Script

No projeto Apps Script, abra **Configurações do projeto > Propriedades do script** e configure:

- `GOOGLE_CLIENT_ID`: ID do cliente OAuth Web.
- `ALLOW_REGISTRATION`: `true` para permitir cadastro ou `false` para desativá-lo.
- `APP_URL`: origem pública da aplicação usada para compor links de redefinição de senha.
- `ADMIN_EMAIL` e `ADMIN_SENHA`: use somente durante a execução manual de `criarAdmin` para provisionar a conta administrativa. Remova ou limpe essas propriedades após a criação.

Nunca coloque senhas, tokens ou segredos em variáveis `VITE_*`, no código do navegador ou no repositório. As variáveis `VITE_*` são incluídas no bundle público.

## Implantar o Apps Script

O backend está em `apps-script/Codigo.gs`.

> Atenção: em 29/11/2026 o código publicado no editor do Apps Script era diferente deste arquivo. Não cole um sobre o outro sem comparar.

1. Abra ou sincronize esse arquivo no projeto Apps Script vinculado à planilha e autorize o acesso solicitado ao Google Sheets.
2. Crie uma implantação do tipo **App da Web**.
3. Defina **Executar como**: **Eu**.
4. Defina **Quem pode acessar**: **Qualquer pessoa**. O acesso às operações continua sujeito à autenticação e autorização implementadas pelo backend.
5. Ao publicar alterações futuras, edite a implantação existente e selecione uma nova versão. Mantenha a mesma implantação e a mesma URL `/exec` para evitar reconfigurar o frontend.
6. Configure essa URL como `APPS_SCRIPT_URL` no ambiente da função `/api`.

Não publique chaves, senhas, tokens de sessão ou URLs reais de implantação em documentação ou commits. Use `.env.example` apenas como modelo com placeholders.
