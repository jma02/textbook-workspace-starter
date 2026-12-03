# Textbook Workspace Starter

Build an exercise website from any textbook PDF. The workspace links problems to passages in the book and keeps a searchable exercise list, LaTeX drafts, progress, and chapter notes alongside the viewer. Drafts autosave in the browser and can be exported. An optional GitHub App can sync drafts to a private repository.

## Use the Codex skill

The [Build a Textbook Workspace skill](.agents/skills/build-textbook-workspace/SKILL.md) is included in this repository. Open the checkout in Codex, attach a textbook PDF, and ask:

> Use `$build-textbook-workspace` to create an exercise website from this PDF.

## Run locally

Use Node.js 20.19 or newer and run `npm start`. Open the local URL printed in the terminal. The starter includes a short original sample. Use `npm test` to run checks and `npm run build` to create a deployable worker.

To start a book workspace, save your PDF as `content/textbook.pdf` and replace `public/exercises.json`. The `content/` directory is excluded from version control. Run `npm run validate -- public/exercises.json content/textbook.pdf` to check the catalog against the PDF. PDF checks use Poppler's `pdfinfo` and `pdftotext` commands.

## Catalog format

| Field | Format |
| --- | --- |
| `title` | Name displayed in the workspace |
| `book.pageCount` | Number of physical pages in the selected PDF |
| `chapters` | Objects with `id`, `title`, `pdfPage`, and optional printed `page` |
| `exercises` | Objects with unique `id`, numeric `chapter`, `title`, short `label`, `latex`, `pdfPage`, optional printed `page`, `figures`, `references`, and optional `laterCitations` |
| Reading entries | Objects with `kind`, `id`, `title`, `pdfPage`, optional printed `page`, and optional literal `anchor` from that physical page |
| `figures` | Filenames relative to `public/figures/` |

Use one-based physical `pdfPage` values throughout. Printed page numbers can be omitted if they don't apply. Use stable IDs such as `2.1`, `A-1`, or `review-3`. Keep earlier reading in `references`. Use `laterCitations` for passages ahead of the problem that it explicitly cites. Use `[]` when there are no figures or references.

## Host on ChatGPT Sites

Create a fresh Sites project and give its Worker a `BOOKS` R2 binding. Add the `DB` D1 binding for optional GitHub sync. Use the generated project ID in `.openai/hosting.json` and publish the built worker from `dist/server/index.js`. Set a random 32-byte hex secret as `TEXTBOOK_UPLOAD_TOKEN`, deploy, and run `node scripts/upload-textbook.mjs SITE_URL PDF_PATH`. Supply the upload token and any Sites service token through the helper's hidden stdin prompt. After upload, remove the upload secret and redeploy the saved version. The viewer uses the site's own `/textbook.pdf` endpoint. Keep the site's intended audience when deploying.

GitHub sync requires a separate App registration for the hosted workspace. Configure `GITHUB_SETUP_OWNER_ID` with the App owner's numeric GitHub user ID and `TOKEN_ENCRYPTION_KEY` with a base64-encoded 32-byte random key, then open `/setup/github`. Install the resulting App on a private drafts repository and enable autosave from the workspace. The browser editor works before GitHub is configured.
