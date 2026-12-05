# Meeting AI — Assistente Inteligente de Reuniões

Aplicação web responsiva em português do Brasil para gestão estruturada de reuniões, transcrição em tempo real (e por segmentos), **importação de reuniões gravadas**, geração de atas com evidências, exportação documental (`.md`, PDF de impressão e `.docx` OOXML real), plano de ação, agenda local e chat contextual com IA em runtime seguro de servidor.

## Arquitetura e Estratégia de Provedores (`ITranscriptionProvider` / `IRecordedTranscriptionProvider`)

- **`server.ts`, `server/liveProviders.ts`, `server/groqSegmentedWorker.ts` & `server/providerBenchmark.ts`**: Runtime seguro em Node.js + Express com middleware Vite em desenvolvimento, entrega estática em produção e pontes WebSocket dedicadas:
  - **`/ws/transcription/gemini`**: Google Gemini Live API (`gemini-3.5-transcribe-live`, `v1beta`, `GEMINI_API_KEY`) com áudio PCM 16 kHz mono e eventos `interimInputTranscription` (parcial) e `inputTranscription` (final).
  - **`/ws/transcription/assemblyai`**: AssemblyAI Streaming v3 (`assemblyai-stt-3-7-realtime`, `wss://streaming.assemblyai.com/v3/ws`, `ASSEMBLYAI_API_KEY` sem prefixo `Bearer`) enviando quadros binários PCM 16-bit LE 16 kHz (`~100 ms`), tratando eventos `Begin`, `Turn` (`end_of_turn` + `turn_is_formatted` + timestamps em `words`) e encerramento oficial `{"type": "Terminate"}`.
  - **`/ws/transcription/groq`**: Groq Whisper Large v3 (`whisper-large-v3`) e Large v3 Turbo (`whisper-large-v3-turbo`) com `GROQ_API_KEY`. **Modo explicitamente identificado como por segmentos (~7,5s, configurável entre 5–10s), e não streaming nativo**: o servidor gera arquivos **RIFF/WAVE PCM 16 kHz mono 16-bit independentes e válidos** com janela de sobreposição de `1,5s`, aplica deduplicação lexical na fronteira (`deduplicateBoundaryOverlap`), injeta cauda de contexto recente no parâmetro `prompt` (`~200` caracteres) e trata limites/cotas (`429`).
  - **`/ws/transcription/self-hosted`**: Ponte exclusiva para servidores próprios autenticados de **NVIDIA Nemotron 3.5 ASR Streaming 0.6B** (`NEMOTRON_ASR_URL` + `NEMOTRON_ASR_TOKEN`) e **Faster-Whisper / RealtimeSTT** (`REALTIMESTT_URL` + `REALTIMESTT_TOKEN`), com validação SSRF (bloqueando IPs de metadados e credenciais na URL) e cabeçalho `Authorization: Bearer <token>`. **Nunca simula execução desses modelos no AI Studio** quando credenciais ou servidor estão ausentes/inacessíveis.
  - **`/api/transcription/providers` e `/api/transcription/test`**: Validação real de conexão (handshake WebSocket v1beta/v3, consulta de modelo Groq `/v1/models/:id` e handshake WebSocket/HTTP autenticado para servidores próprios), retornando `nao_configurado`, `pronto`, `conectando`, `indisponivel` ou `cota_esgotada`.
  - **`/api/transcription/benchmark`**: Compara dois provedores configurados usando exatamente o mesmo áudio fictício em pt-BR, registrando latência até primeiro texto (TTFT), latência até primeiro segmento final e erros em nomes, números e termos técnicos.
- **Exportação de Ata e Exclusões Confirmadas**:
  - Exportação exclusiva da reunião selecionada em **Markdown (`.md`)**, **impressão/salvamento em PDF** (`@media print` em layout próprio) e **DOCX real** (OOXML gerado via biblioteca `docx`) com prévia editável e selo explícito **`MINUTA — não aprovada`** quando aplicável.
  - Exclusão confirmada para segmentos, atas e reuniões em cascata (`retainedMediaBlobs` e `segmentEmbeddings` removidos automaticamente), mantendo **regra clara para tarefas (`ActionItem`) e compromissos (`CalendarEvent`) já cadastrados**: preservar por padrão ou remover explicitamente mediante marcação do usuário.

## Configuração e Limites

Configure apenas variáveis de servidor (nunca persista segredos no navegador):

| Variável de Servidor | Provedor / Função | Observação / Limite |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | Gemini Live (`gemini-3.5-transcribe-live`), Transcrição (`gemini-3.5-transcribe`), Ata/Chat (`gemini-4-hydrogen`), Embeddings (`gemini-embedding-2`) | Compatível com camada gratuita; nunca ativa faturamento automático. |
| `ASSEMBLYAI_API_KEY` | AssemblyAI STT 3.7 Realtime (`assemblyai-stt-3-7-realtime`) e arquivos (`universal-2`) | Streaming WebSocket v3 com quadros PCM de 50–1000 ms; créditos iniciais conforme conta. |
| `GROQ_API_KEY` | Groq Whisper Large v3 e v3 Turbo (`whisper-large-v3`, `whisper-large-v3-turbo`) | **Modo por segmentos (~5–10s), não streaming nativo**. Teto gratuito típico: 25 MB/arquivo, ~20 RPM, 7.200 s/hora e cobrança mínima de 10s por segmento na API. |
| `NEMOTRON_ASR_URL`, `NEMOTRON_ASR_TOKEN` | NVIDIA Nemotron 3.5 ASR Streaming 0.6B | Requer servidor próprio autenticado (`ws://`, `wss://`, `http://`, `https://`). Permanece `nao_configurado` ou `indisponivel` sem servidor real. |
| `REALTIMESTT_URL`, `REALTIMESTT_TOKEN` | Faster-Whisper / RealtimeSTT (streaming) | Requer servidor próprio autenticado. Nunca simulado localmente. |
| `FASTER_WHISPER_URL`, `FASTER_WHISPER_TOKEN` | Faster-Whisper Local (arquivos importados) | Processamento HTTP local autenticado sem envio de áudio à nuvem. |

- **Limites de gravações importadas (`/api/recorded/prepare`)**: até **150 MB** por arquivo (`MP3`, `WAV`, `M4A`, `OGG/OPUS`, `MP4`, `WEBM`), extração exclusiva de faixa de áudio (`-vn`) via `FFmpeg`/`FFprobe`, divisão em blocos de **5 minutos** com **3 segundos** de sobreposição e concorrência máxima de `2` blocos.

## Privacidade, Consentimento e Troca de Fornecedor

- **Consentimento explícito antes de iniciar**: Nenhuma captura via microfone/aba (`getUserMedia`/`getDisplayMedia`) ou envio inicia automaticamente. A interface informa qual provedor/modelo receberá o áudio e exige confirmação de autorização de todos os participantes.
- **Troca de fornecedor apenas em nova sessão com autorização**: Durante uma sessão ativa ou pausada, o provedor permanece travado; falhas de rede, cota (`429`) ou erro de chave (`401`/`403`) **nunca trocam de provedor automaticamente nem ativam cobrança**.
- **Sem retenção padrão de áudio bruto**: Arquivos temporários do servidor são removidos após conclusão, cancelamento ou TTL de 30 minutos. No navegador (`IndexedDB`), apenas dados estruturados e preferências não sensíveis são salvos por padrão (retenção local de áudio importado é estritamente opcional e removível).

## Testes Executados e Comparativo Real com Áudio Fictício

### 1. Verificações Técnicas Executadas
1. **Validação TypeScript & Build (`npm run lint` + Vite build)**: Aprovado sem erros após todas as implementações.
2. **Geração de WAV independente Groq & Deduplicação (`server/groqSegmentedWorker.ts`)**: Buffer PCM 16 kHz mono de `6,0s` envolto por `buildWavBufferFromPcm16k` foi inspecionado com `ffprobe` (`format_name: wav`, `codec_name: pcm_s16le`, `sample_rate: 16000`, `channels: 1`, `duration: 6.000000`). A função `deduplicateBoundaryOverlap` removeu corretamente as 3 palavras sobrepostas de fronteira (`"migração do cluster"`).
3. **Validação SSRF (`validateSelfHostedEndpointUrl`)**: Rejeitou URL de metadados (`http://169.254.169.254/latest/meta-data`) e credenciais embutidas (`wss://user:pass@...`), aceitando endpoint válido com conversão segura para `wss://`.
4. **Endpoints `/api/transcription/test` e pontes WebSocket**:
   - `gemini_live_stt`: sessão real Live API (`v1beta`, `gemini-3.5-transcribe-live`) validada com status `pronto` em **`365 ms`**.
   - `gemini_file_stt`: modelo `gemini-3.5-transcribe` (`v1beta`) validado com status `pronto` em **`90 ms`**.
   - `assemblyai_stt_3_7`, `groq_whisper_v3`, `groq_whisper_v3_turbo`, `nvidia_nemotron_asr`, `faster_whisper_realtimestt`: sem chaves/servidores próprios definidos no ambiente atual, retornaram **`nao_configurado`** tanto via REST quanto via WebSocket (`/ws/transcription/assemblyai`, `/ws/transcription/groq`, `/ws/transcription/self-hosted`), sem qualquer simulação.

### 2. Comparativo Real de Dois Provedores Disponíveis (Mesmo Áudio Fictício)

- **Áudio fictício utilizado (`fictional_novatech_ptbr_v1`)**: `25,98 s`, WAV PCM `16.000 Hz` mono (`831.438 bytes`), sintetizado com `gemini-3.8-flash-lite-tts` a partir do roteiro fictício:
  > *"Olá, aqui é Mariana Vasconcelos com Ricardo Nogueira na reunião fictícia da NovaTech. O orçamento aprovado é de 48.750 reais para a entrega de 14 de março às 15h30, com meta de reduzir em 35% a latência do cluster PostgreSQL e Kubernetes usando WebSocket PCM 16 kHz."*

| Métrica Observada | Provedor A: `gemini-3.5-transcribe-live` (`gemini_live_stt`) | Provedor B: `gemini-3.5-transcribe` (`gemini_file_stt`) |
| :--- | :--- | :--- |
| **Modo** | Streaming em tempo real (Live API `v1beta`) | Transcrição em lote/arquivo (`generateContent v1beta`) |
| **Latência até 1º texto (TTFT)** | **`578 ms`** (`54` eventos parciais) | **`1.026 ms`** (`0` parciais) |
| **Latência até 1º segmento final** | **`16.220 ms`** (fim de turno; total `19.479 ms`) | **`1.026 ms`** (total `1.026 ms`) |
| **Erros em nomes** (`Mariana`, `Vasconcelos`, `Ricardo`, `Nogueira`, `NovaTech`) | **0 erros** (todos preservados) | **0 erros** (todos preservados; inseriu artigos *"a Mariana... com o Ricardo"*) |
| **Erros em números** (`48.750`, `14 de março`, `15h30`, `35%`, `16 kHz`) | **0 erros** (normalizou para `R$ 48.750` e `15:30`) | **0 erros** (normalizou para `R$ 48.750` e `15:30`) |
| **Erros em termos técnicos** (`PostgreSQL`, `Kubernetes`, `WebSocket`, `PCM`, `latência`) | **0 erros** (todos preservados) | **0 erros** (todos preservados) |

*(Provedores externos adicionais como AssemblyAI STT 3.7 Realtime, Groq Whisper v3/Turbo, NVIDIA Nemotron 3.5 ASR e Faster-Whisper/RealtimeSTT não puderam ser incluídos no comparativo numérico deste ambiente porque suas chaves/servidores próprios não estavam configurados; quando configurados no servidor, o mesmo comparativo pode ser executado diretamente em **Configurações > IA e Transcrição** ou via `POST /api/transcription/benchmark`.)*

## Execução Local

```bash
npm install
npm run dev      # Inicia Express + WebSocket + Vite na porta 3000
npm run lint     # Verificação de tipos TypeScript (tsc --noEmit)
npm run build    # Gera bundle de produção em dist/
npm run start    # Executa servidor em modo produção
```
