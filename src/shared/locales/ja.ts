// Japanese interface text. Keys are the app's English strings (see shared/i18n.ts). Written
// for this app; add entries freely, anything missing simply shows in English.
export const ja: Record<string, string> = {
  // ----- menus -----
  'File': 'ファイル', 'Edit': '編集', 'View': '表示', 'Tools': 'ツール', 'Transfer': '転送', 'Window': 'ウィンドウ', 'Help': 'ヘルプ', 'Exit': '終了',
  'Quick Connect': 'クイック接続', 'Session Manager': 'セッション マネージャー', 'New Session': '新しいセッション', 'New Local Shell': '新しいローカル シェル',
  'Open Workspace': 'ワークスペースを開く', 'Save Workspace': 'ワークスペースを保存', 'Reconnect': '再接続', 'Disconnect': '切断', 'Close Tab': 'タブを閉じる',
  'Clone Session': 'セッションを複製', 'Default Session': '既定のセッション', 'Edit Several Sessions': '複数のセッションを編集',
  'Import Hosts from OpenSSH Config': 'OpenSSH の設定からホストをインポート', 'Import Sessions and Settings': 'セッションと設定のインポート',
  'Export Sessions and Settings': 'セッションと設定のエクスポート', 'Open Settings Folder': '設定フォルダーを開く', 'Open Log Folder': 'ログ フォルダーを開く',
  'Copy': 'コピー', 'Paste': '貼り付け', 'Select All': 'すべて選択', 'Find': '検索', 'Clear Scrollback': 'スクロールバックを消去',
  'Highlight a Word': '単語を強調表示', 'Clear Quick Highlights': 'クイック強調表示を解除', 'Search the Web for Selection': '選択範囲を Web で検索',
  'Print Screen': '画面を印刷', 'Print Selection': '選択範囲を印刷',
  'Button Bar': 'ボタン バー', 'Command Window': 'コマンド ウィンドウ', 'Hex View': '16 進表示', 'Zoom In': '拡大', 'Zoom Out': '縮小', 'Actual Size': '実際のサイズ',
  'Tabbed': 'タブ表示', 'Tile Side by Side': '左右に並べる', 'Tile Stacked': '上下に並べる', 'Tile Grid': 'グリッドに並べる', '132 Columns': '132 桁',
  'Screen Reader Mode': 'スクリーン リーダー モード', 'Appearance': '外観', 'Next Tab': '次のタブ', 'Previous Tab': '前のタブ',
  'Active Sessions': 'アクティブなセッション', 'Go to Connect Bar': '接続バーへ移動', 'Lock Tab': 'タブをロック', 'Lock All Tabs': 'すべてのタブをロック',
  'Key Manager': 'キー マネージャー', 'Smart Card Keys': 'スマート カードのキー', 'SSH Agent': 'SSH エージェント', 'Trusted Host Keys': '信頼済みホスト キー',
  'Forget Cached Key Passphrases': 'キャッシュしたパスフレーズを消去', 'Saved Logins': '保存済みログイン', 'Master Password': 'マスター パスワード',
  'Lock Saved Passwords': '保存済みパスワードをロック', 'Keyword Highlighting': 'キーワードの強調表示', 'Terminal Options': '端末のオプション',
  'Key Mapping': 'キー マッピング', 'Command Manager': 'コマンド マネージャー', 'Send Saved Command': '保存済みコマンドを送信',
  'Add Button to Button Bar': 'ボタン バーにボタンを追加', 'Run Script': 'スクリプトを実行', 'Stop Script': 'スクリプトを停止',
  'Start or Stop Recording Script': 'スクリプトの記録を開始/停止', 'Start or Stop Logging': 'ログの開始/停止', 'Pause or Resume Logging': 'ログの一時停止/再開',
  'Customize Menus and Toolbar': 'メニューとツール バーのカスタマイズ', 'TFTP Server': 'TFTP サーバー', 'Check for Updates': '更新の確認',
  'Open ssh:// and telnet:// Links with This App': 'ssh:// と telnet:// のリンクをこのアプリで開く', 'Project Website': 'プロジェクトの Web サイト',
  'Open SFTP Tab': 'SFTP タブを開く', 'Upload with ZMODEM': 'ZMODEM でアップロード', 'Send XMODEM': 'XMODEM で送信', 'Send XMODEM-1K': 'XMODEM-1K で送信',
  'Receive XMODEM': 'XMODEM で受信', 'Send YMODEM': 'YMODEM で送信', 'Receive YMODEM': 'YMODEM で受信', 'Send Kermit': 'Kermit で送信', 'Receive Kermit': 'Kermit で受信',
  'Mainframe File Transfer (IND$FILE)': 'メインフレーム ファイル転送 (IND$FILE)', 'Cancel Transfer': '転送をキャンセル', 'Send Break': 'ブレークを送信',
  'Transfer Options': '転送のオプション', 'Open Download Folder': 'ダウンロード フォルダーを開く', 'About': 'バージョン情報', 'Keyboard Shortcuts': 'キーボード ショートカット',
  'Undo': '元に戻す', 'Redo': 'やり直し', 'Cut': '切り取り', 'Minimize': '最小化', 'Toggle Full Screen': '全画面表示の切り替え', 'Reload': '再読み込み',
  'Toggle Developer Tools': '開発者ツールの切り替え', 'Language': '言語',

  // ----- toolbar, session manager, status bar -----
  'Connect': '接続', 'Local': 'ローカル', 'Clone': '複製', 'Log': 'ログ', 'Keys': 'キー', 'Layout': 'レイアウト', 'Sessions': 'セッション',
  'Alt+Q Quick Connect · Alt+M Session Manager · Ctrl+Tab Next Tab': 'Alt+Q クイック接続 · Alt+M セッション マネージャー · Ctrl+Tab 次のタブ',
  'Double-click a saved session to connect.': '保存済みセッションをダブルクリックして接続します。',
  'Filter sessions': 'セッションを絞り込み', 'Session manager': 'セッション マネージャー', 'user@host or session name': 'user@host またはセッション名',
  'Highlight': '強調表示', 'New session': '新しいセッション', 'New folder': '新しいフォルダー', 'New Folder': '新しいフォルダー', 'Rename': '名前の変更',
  'Delete': '削除', 'Properties': 'プロパティ', 'Connect All': 'すべて接続', 'Double-click a saved session, or start a': '保存済みセッションをダブルクリックするか、次を開始:',
  'No open tabs.': '開いているタブはありません。', 'Connecting...': '接続中...', 'Ready': '準備完了', 'Connected for': '接続時間',
  'Main toolbar': 'メイン ツール バー', 'Toolbar': 'ツール バー', 'Button bar': 'ボタン バー', 'Drag to resize': 'ドラッグしてサイズ変更',
  'Close tab': 'タブを閉じる', 'Logging to a file': 'ファイルにログ記録中', 'Recording a script': 'スクリプトを記録中', 'Locked': 'ロック中',
  'Find in scrollback': 'スクロールバック内を検索', 'Next match': '次の一致', 'Previous match': '前の一致', 'Match case': '大文字と小文字を区別', 'Regex': '正規表現',
  'Add a button that sends text to your sessions': 'セッションにテキストを送るボタンを追加',
  '+ Add a button that sends text to your sessions': '+ セッションにテキストを送るボタンを追加', 'Send to': '送信先', 'Where commands are sent': 'コマンドの送信先',

  // ----- common buttons -----
  'OK': 'OK', 'Cancel': 'キャンセル', 'Close': '閉じる', 'Save': '保存', 'Apply': '適用', 'Continue': '続行', 'Back': '戻る', 'Done': '完了', 'Add': '追加',
  'Remove': '削除', 'Remove All': 'すべて削除', 'Remove Selected': '選択項目を削除', 'Import': 'インポート', 'Export': 'エクスポート', 'Browse': '参照',
  'Open': '開く', 'Skip': 'スキップ', 'Stop': '停止', 'Lock': 'ロック', 'Unlock': 'ロック解除', 'Confirm': '確認', 'Generate': '生成', 'Move up': '上へ',
  'Move down': '下へ', 'Use Defaults': '既定値に戻す', 'Save and Connect': '保存して接続', 'Accept Once': '今回のみ許可', 'Accept and Save': '許可して保存',
  'Replace and Save': '置き換えて保存', 'Yes': 'はい', 'No': 'いいえ', 'On': 'オン', 'Off': 'オフ', 'None': 'なし', 'Nothing': 'なし', 'Optional': '省略可',
  'default': '既定', 'Edit Sessions': 'セッションの編集', 'Go To': '移動', 'Loading...': '読み込み中...', 'Status': '状態', 'Name': '名前', 'Type': '種類',
  'Size': 'サイズ', 'Modified': '更新日時', 'Folder': 'フォルダー', 'Description': '説明', 'Comment': 'コメント', 'Label': 'ラベル', 'Action': '動作',
  'Command': 'コマンド', 'Key': 'キー', 'Color': '色', 'Colors': '配色', 'Format': '形式', 'Direction': '方向', 'Target': '対象', 'Uploads': 'アップロード',

  // ----- session dialog -----
  'Connection': '接続', 'Authentication': '認証', 'Terminal': '端末', 'Advanced': '詳細', 'Logging': 'ログ', 'Proxy': 'プロキシ', 'Port Forwarding': 'ポート転送',
  'Server name': 'サーバー名', 'Untrusted certificates': '信頼されていない証明書', 'Baud rate': 'ボー レート', 'Data bits': 'データ ビット', 'Parity': 'パリティ',
  'Stop bits': 'ストップ ビット', 'Flow control': 'フロー制御', 'Enter sends': 'Enter で送信', 'Local echo': 'ローカル エコー', 'Modem': 'モデム',
  'Phone number': '電話番号', 'Init string': '初期化文字列', 'Dialing': 'ダイヤル方式', 'Hang up': '切断', 'Shell': 'シェル', 'Start in': '開始フォルダー',
  'Full screen': '全画面', 'Client command': 'クライアントのコマンド', 'Model': 'モデル', 'Keys in a 3270 session': '3270 セッションのキー', 'Algorithms': 'アルゴリズム',
  'Encryption': '暗号化', 'Host key': 'ホスト キー', 'Key exchange': '鍵交換', 'Rules': 'ルール', 'Local forwarding': 'ローカル転送', 'Remote forwarding': 'リモート転送',
  'Session name': 'セッション名', 'Protocol': 'プロトコル', 'Hostname': 'ホスト名', 'Host': 'ホスト', 'Port': 'ポート', 'Username': 'ユーザー名',
  'Password': 'パスワード', 'Save password': 'パスワードを保存', 'Save session': 'セッションを保存', 'Private key': '秘密鍵', 'Certificate': '証明書',
  'Methods': '認証方式', 'Saved login': '保存済みログイン', 'Passphrase': 'パスフレーズ', 'Agent forwarding': 'エージェント転送', 'X11 forwarding': 'X11 転送',
  'X display': 'X ディスプレイ', 'Connect via': '接続経路', 'Jump session': '踏み台セッション', 'Direct (no jump host)': '直接 (踏み台なし)',
  'Proxy server': 'プロキシ サーバー', 'Proxy port': 'プロキシ ポート', 'Proxy username': 'プロキシのユーザー名', 'Proxy password': 'プロキシのパスワード',
  'Terminal type': '端末の種類', 'Font': 'フォント', 'Font size': 'フォント サイズ', 'Line spacing': '行間', 'Letter spacing (px)': '文字間隔 (px)',
  'Scrollback lines': 'スクロールバック行数', 'Character encoding': '文字コード', 'Answerback': '応答メッセージ', 'Sign-in prompts': 'サインインの入力',
  'Ask for passwords, passphrases and codes in the terminal instead of a dialog (shows MFA QR codes as sent)': 'パスワード、パスフレーズ、コードをダイアログではなく端末で入力する (MFA の QR コードもそのまま表示)',
  'Keepalive (sec)': 'キープアライブ (秒)', '0 turns keepalive off.': '0 でキープアライブを無効にします。', 'Trace connection': '接続のトレース',
  'Auto reconnect': '自動再接続', 'Reconnect automatically if the connection drops': '接続が切れたら自動的に再接続する', 'Attempts': '試行回数',
  'Logon script': 'ログオン スクリプト', 'Script arguments': 'スクリプトの引数', 'Logon actions': 'ログオン時の操作', 'Wait for': '待機する文字列', 'Then send': '送信する文字列',
  'Add step': '手順を追加', 'Log automatically': '自動的にログを記録', 'Start logging when this session connects': 'このセッションの接続時にログ記録を開始する',
  'File name': 'ファイル名', 'Existing file': '既存のファイル', 'Append': '追記', 'Add to the end of an existing file': '既存のファイルの末尾に追加する',
  'Replace an existing file': '既存のファイルを置き換える', 'New file daily': '毎日新しいファイル', 'Timestamps': 'タイムスタンプ', 'Header': 'ヘッダー', 'Footer': 'フッター',
  'Line prefix': '行の接頭辞', 'Kerberos principal': 'Kerberos プリンシパル', 'Server principal': 'サーバー プリンシパル', 'Smart card library': 'スマート カード ライブラリ',
  'Card': 'カード', 'Encrypt the connection with TLS': 'TLS で接続を暗号化する', 'Dial out through a modem on this port first': '先にこのポートのモデムで発信する',
  'Hang up when the session closes': 'セッションを閉じるときに切断する', 'Tone': 'トーン', 'Pulse': 'パルス', 'Compression (zlib): faster on slow links, slower on fast ones': '圧縮 (zlib): 低速回線では速く、高速回線では遅くなります',
  'Allow Legacy Algorithms': '旧式のアルゴリズムを許可', 'Show what you type (for devices that do not echo)': '入力した文字を表示する (エコーしない機器向け)',
  'Show remote graphical programs on a local X server': 'リモートのグラフィカル プログラムをローカルの X サーバーに表示する',

  // ----- dialogs -----
  'Generate...': '生成...', 'Copy public key': '公開鍵をコピー', 'Install on server...': 'サーバーにインストール...',
  'Install Public Key': '公開鍵のインストール', 'No keys yet. Generate one to get started.': 'キーはまだありません。まず生成してください。',
  'Saved in your .ssh folder, with a .pub file next to it.': '.ssh フォルダーに保存され、隣に .pub ファイルが作成されます。',
  'Optional but recommended. It encrypts the key file.': '省略可能ですが推奨します。キー ファイルを暗号化します。',
  'No saved logins yet.': '保存済みログインはまだありません。', 'The agent holds no keys.': 'エージェントにキーはありません。', 'Add Key...': 'キーを追加...',
  'Keep added keys': '追加したキーを保持', 'Filter by host or fingerprint': 'ホストまたはフィンガープリントで絞り込み', 'Import known_hosts...': 'known_hosts をインポート...',
  'Export known_hosts...': 'known_hosts をエクスポート...', 'Saved fingerprint:': '保存済みのフィンガープリント:', 'Current password': '現在のパスワード', 'New password': '新しいパスワード',
  'Repeat new password': '新しいパスワード (確認)', 'Remove Master Password': 'マスター パスワードを削除', 'Choose a Lock Password': 'ロック用パスワードの設定',
  'Unlock Tabs': 'タブのロック解除', 'Unlock Saved Passwords': '保存済みパスワードのロック解除', 'Passphrases are kept in memory only, never written to disk.': 'パスフレーズはメモリにのみ保持され、ディスクには書き込まれません。',
  'Remember key passphrases': 'キーのパスフレーズを記憶', 'Forget now': '今すぐ消去', 'File Transfer Options': 'ファイル転送のオプション', 'Save received files in': '受信したファイルの保存先',
  'Your Downloads folder': 'ダウンロード フォルダー', 'Start automatically when the remote side runs sz or rz': 'リモートで sz または rz が実行されたら自動的に開始する',
  'Replace files?': 'ファイルを置き換えますか?', 'Download folder': 'ダウンロード フォルダー', 'Home folder': 'ホーム フォルダー', 'This folder is empty.': 'このフォルダーは空です。',
  'Type a path and press Enter': 'パスを入力して Enter を押してください', 'Show file': 'ファイルを表示', 'queued': '待機中',
  'Mainframe File Transfer': 'メインフレーム ファイル転送', 'Host system': 'ホスト システム', 'Host file': 'ホスト ファイル', 'Host options': 'ホストのオプション',
  'Receive from host (GET)': 'ホストから受信 (GET)', 'Send to host (PUT)': 'ホストへ送信 (PUT)', 'Text (ASCII, CR LF)': 'テキスト (ASCII、CR LF)', 'Binary': 'バイナリ',
  'Add to the end of the destination file': '転送先ファイルの末尾に追加する', 'Listen on': '待ち受けアドレス', 'UDP port': 'UDP ポート',
  'Let devices upload files into the folder': '機器からフォルダーへのアップロードを許可する', 'Uploads may replace files that are already there': 'アップロードで既存のファイルを置き換えることを許可する',
  'all interfaces': 'すべてのインターフェイス', 'Add keyword': 'キーワードを追加', 'Text or pattern': 'テキストまたはパターン',
  'Add mapping': 'マッピングを追加', 'Click, then press keys': 'クリックしてキーを押してください', 'Click, then press keys. Backspace clears.': 'クリックしてキーを押してください。Backspace で消去します。',
  'Sends': '送信内容', 'Add command': 'コマンドを追加', 'Type to find a command': '入力してコマンドを検索', 'Text to send': '送信するテキスト', 'Send text': 'テキストを送信',
  'Run a script': 'スクリプトを実行', 'Run command': 'コマンドを実行', 'Add a button': 'ボタンを追加', 'Delete Button': 'ボタンを削除', 'Menu name': 'メニュー名', 'Menu text': 'メニューの表示名',
  'Custom menu': 'カスタム メニュー', 'Add Item': '項目を追加', 'A line between items': '項目間の区切り線', 'Kiosk mode': 'キオスク モード', 
  'App theme': 'アプリのテーマ', 'Dark': 'ダーク', 'Light': 'ライト', 'Match the system': 'システムに合わせる', 'App default': 'アプリの既定',
  'Terminal colors (sessions can choose their own on the Terminal page):': '端末の配色 (セッションごとに [端末] ページで変更できます):',
  'Connect a terminal tab first.': '先に端末タブを接続してください。', 'Open a terminal tab first.': '先に端末タブを開いてください。',
  'Select some text in a terminal first.': '先に端末でテキストを選択してください。', 'No connected session to send to.': '送信先の接続済みセッションがありません。',
  'No transfer is running in this tab.': 'このタブでは転送が実行されていません。', 'That is not available in kiosk mode.': 'キオスク モードでは使用できません。',
  'That item is not available here.': 'この項目はここでは使用できません。', 'The session is still connected.': 'セッションはまだ接続されています。',
  'Close Tabs': 'タブを閉じる', 'Rename Tab': 'タブ名の変更', 'New Tab Group': '新しいタブ グループ', 'Record Script': 'スクリプトの記録', 
  'Read Card': 'カードを読み取る', 'Reading the card...': 'カードを読み取っています...', 'Loading keys...': 'キーを読み込んでいます...',
  'No keys found. Generate or import one in the Key Manager.': 'キーが見つかりません。キー マネージャーで生成またはインポートしてください。',
  'Logins use': '使用するログイン', 'Encrypted with your OS keychain': 'OS のキーチェーンで暗号化',
  'The password is encrypted with your OS keychain.': 'パスワードは OS のキーチェーンで暗号化されます。', 'Forget the saved password': '保存済みパスワードを消去',
  'Double-click selection stops at these characters.': 'ダブルクリックでの選択はこれらの文字で止まります。',
  'Plain text (escape codes removed)': 'プレーン テキスト (エスケープ コードを除去)', 'Raw (exact bytes received)': '未加工 (受信したバイトのまま)',
  'Add the date and time to each line (plain text only)': '各行に日時を付ける (プレーン テキストのみ)', 'Mainframe file transfer (IND$FILE)': 'メインフレーム ファイル転送 (IND$FILE)',
  'Shortcut, e.g. Ctrl+Alt+1': 'ショートカット (例: Ctrl+Alt+1)', 'Change this setting': 'この設定を変更', 'Open Link': 'リンクを開く', 'Open Links': 'リンクを開く',
  'Stop highlighting': '強調表示を解除', 'Repeat': '繰り返し', 'seconds': '秒', 'redial': '再ダイヤル', 'times, every': '回、間隔',
  'Waits 2, 4, 8, 16, then 30 seconds between tries': '試行の間隔は 2、4、8、16 秒、以降 30 秒です', 'File transfer': 'ファイル転送', 'Script': 'スクリプト',
  'Arguments': '引数', 'Script file (.js or .py)': 'スクリプト ファイル (.js または .py)', 'Optional arguments (kg.args)': '引数 (省略可、kg.args)',
  'Default shell': '既定のシェル', 'Destination host': '転送先ホスト', 'Listen address': '待ち受けアドレス', 'Add rule': 'ルールを追加', 'hostname or IP': 'ホスト名または IP',
  'same as hostname': 'ホスト名と同じ',

  // ----- FTP, TN3270 printer sessions, mainframe transfers -----
  'Implicit TLS': '暗黙的 TLS', 'TLS from the first byte (usually port 990) instead of AUTH TLS': 'AUTH TLS ではなく最初から TLS を使う (通常はポート 990)',
  'The file browser needs an SSH2 or FTP session.': 'ファイル ブラウザーには SSH2 または FTP のセッションが必要です。',
  'Session type': 'セッションの種類', 'Display (3278/3279)': 'ディスプレイ (3278/3279)', 'Printer (3287)': 'プリンター (3287)', 'Printer LU': 'プリンター LU',
  'Empty: the host assigns one': '空欄: ホストが割り当てます', 'Print to': '出力先', 'The default printer': '既定のプリンター', 'Text files in a folder': 'フォルダー内のテキスト ファイル',
  'Empty: the download folder': '空欄: ダウンロード フォルダー', 'Job ends after (sec)': 'ジョブ終了までの待ち時間 (秒)', '3270 model': '3270 モデル',
  'Mainframe applications print to this computer. A job ends when the host says so, or after this many seconds without data (0: only when the host says so).': 'メインフレームのアプリケーションがこのコンピューターに印刷します。ジョブはホストが終了を通知したとき、またはこの秒数データが届かなかったときに終了します (0: ホストの通知時のみ)。',
  "Go to the host's command line first (TSO READY, the CMS Ready prompt, or a clear CICS screen). The command is typed at the cursor.": '先にホストのコマンド行 (TSO の READY、CMS の Ready プロンプト、または消去した CICS 画面) に移動してください。コマンドはカーソル位置に入力されます。',
  'Connect a TN3270 tab first.': '先に TN3270 タブを接続してください。',
  "Text sent when the host asks for the terminal's identity (ENQ). \\r and \\n work, and %n, %h, %u and %p give the session name, host, username and port.": 'ホストが端末の識別を要求したとき (ENQ) に送るテキスト。\\r と \\n が使えます。%n、%h、%u、%p はセッション名、ホスト、ユーザー名、ポートになります。',
  'Delete sends DEL (0x7F) instead of ESC [3~': 'Delete で ESC [3~ の代わりに DEL (0x7F) を送る', 'Home sends ESC [1~ (VT220 Find)': 'Home で ESC [1~ を送る (VT220 の Find)',
  'End sends ESC [4~ (VT220 Select)': 'End で ESC [4~ を送る (VT220 の Select)', 'Ctrl+Shift+C copies': 'Ctrl+Shift+C でコピー', 'Ctrl+Shift+V pastes': 'Ctrl+Shift+V で貼り付け',
  'Backspace sends Ctrl+H (some network gear)': 'Backspace で Ctrl+H を送る (一部のネットワーク機器)', 'Shift+Insert pastes': 'Shift+Insert で貼り付け', 'Ctrl+Insert copies': 'Ctrl+Insert でコピー',
  'Ctrl+Break sends a break (Ctrl+C)': 'Ctrl+Break でブレーク (Ctrl+C) を送る',

  // ----- help search -----
  'Search Help': 'ヘルプを検索', 'Search help': 'ヘルプを検索', 'Type a keyword, for example: tunnel, log or font': 'キーワードを入力 (例: トンネル、ログ、フォント)',
  'Menu commands': 'メニュー コマンド', 'Help topics': 'ヘルプ トピック', 'All help topics': 'すべてのヘルプ トピック', 'Results': '結果',
  'Nothing matches. Try another word.': '一致するものがありません。別の言葉で試してください。',
  'Connect to a server': 'サーバーに接続する',
  'Use Quick Connect to type a host name, port and user name, or type user@host in the connect bar and press Enter. Tick "Save session" to keep it in the Session Manager.':
    'クイック接続でホスト名、ポート、ユーザー名を入力するか、接続バーに user@host と入力して Enter を押します。「セッションを保存」にチェックを入れると、セッション マネージャーに残ります。',
  'Save and organize sessions': 'セッションを保存して整理する',
  'The Session Manager lists saved sessions in folders. Double-click a session to connect, drag it to another folder, or right-click it to change its properties, rename, duplicate or delete it.':
    'セッション マネージャーには、保存したセッションがフォルダーごとに表示されます。ダブルクリックで接続、ドラッグで別のフォルダーへ移動、右クリックでプロパティの変更、名前の変更、複製、削除ができます。',
  'Passwords and public keys': 'パスワードと公開鍵',
  'Each session lists the sign-in methods to try in order. Pick a key file on the Authentication page, or create and manage keys in the Key Manager. Saved passwords are encrypted by your operating system.':
    'セッションごとに、試すサインイン方法を順番に指定します。鍵ファイルは [認証] ページで選ぶか、キー マネージャーで作成・管理します。保存したパスワードは OS によって暗号化されます。',
  'SSH agent and agent forwarding': 'SSH エージェントとエージェント転送',
  'The built-in agent holds unlocked keys for the whole app. Turn on agent forwarding for a session to use those keys on the server you connect to.':
    '内蔵エージェントは、ロックを解除した鍵をアプリ全体で保持します。セッションでエージェント転送をオンにすると、接続先のサーバーでもその鍵を使えます。',
  'Trusted host keys': '信頼済みホスト キー',
  'The first time you connect, the app shows the server\'s fingerprint and asks whether to trust it. A changed key is refused until you remove the old one in Trusted Host Keys.':
    '初めて接続するときは、サーバーのフィンガープリントを表示して信頼するかどうかを確認します。キーが変わった場合は、[信頼済みホスト キー] で古いキーを削除するまで接続を拒否します。',
  'Port forwarding and tunnels': 'ポート転送とトンネル',
  'Add local, remote or dynamic (SOCKS) forwards on a session\'s Port Forwarding page. They start when the session connects and stop when it closes.':
    'セッションの [ポート転送] ページで、ローカル、リモート、ダイナミック (SOCKS) 転送を追加します。セッションの接続時に開始し、終了時に停止します。',
  'Jump hosts and proxies': '踏み台ホストとプロキシ',
  'On a session\'s Proxy page, connect through another saved session (a jump host) or through a SOCKS or HTTP proxy. This works for every network protocol.':
    'セッションの [プロキシ] ページで、保存済みの別のセッション (踏み台ホスト) や SOCKS / HTTP プロキシを経由して接続できます。すべてのネットワーク プロトコルで使えます。',
  'Transfer files with SFTP': 'SFTP でファイルを転送する',
  'Open an SFTP tab for the current session to browse the server\'s files. Drag files between the two panes or from your desktop to upload them. FTP and FTPS sessions open the same browser.':
    '現在のセッションの SFTP タブを開くと、サーバーのファイルを参照できます。2 つのペイン間やデスクトップからファイルをドラッグしてアップロードします。FTP / FTPS のセッションも同じブラウザーで開きます。',
  'ZMODEM, XMODEM, YMODEM and Kermit': 'ZMODEM、XMODEM、YMODEM、Kermit',
  'Run rz or sz on the server and the transfer starts by itself, or use the Transfer menu. Received files go to the download folder set in Transfer Options.':
    'サーバーで rz または sz を実行すると転送が自動で始まります。[転送] メニューからも使えます。受信したファイルは [転送のオプション] で設定したダウンロード フォルダーに保存されます。',
  'Log a session to a file': 'セッションをファイルに記録する',
  'Start or stop logging from the Tools menu. Set the file name and what to log on a session\'s Logging page; relative names go in the logs folder in your Documents.':
    'ログの開始と停止は [ツール] メニューから行います。ファイル名と記録内容はセッションの [ログ] ページで設定します。相対パスはドキュメント内のログ フォルダーに保存されます。',
  'Run scripts': 'スクリプトを実行する',
  'Scripts written in JavaScript or Python can send text, wait for prompts and read the screen. Run one from the Tools menu, or record your typing as a new script.':
    'JavaScript や Python のスクリプトで、テキストの送信、プロンプトの待機、画面の読み取りができます。[ツール] メニューから実行するか、入力を記録して新しいスクリプトにします。',
  'Button bar and saved commands': 'ボタン バーと保存したコマンド',
  'Buttons send text or run a script with one click. Keep longer commands in the Command Manager and send them from the picker.':
    'ボタンはワンクリックでテキストを送信したりスクリプトを実行したりします。長いコマンドはコマンド マネージャーに保存して、一覧から送信します。',
  'Send to several sessions at once': '複数のセッションに同時に送信する',
  'The Command Window lets you type a whole line before sending it. Choose "All sessions" as the target to send it to every open session at once.':
    'コマンド ウィンドウでは、1 行を入力してから送信できます。送信先に「すべてのセッション」を選ぶと、開いているすべてのセッションに同時に送信します。',
  'Highlight keywords': 'キーワードを強調表示する',
  'Keyword Highlighting colors words such as "error" in every session. Highlight a Word marks one word in the current tab only.':
    'キーワードの強調表示は、「error」などの単語をすべてのセッションで色分けします。[単語を強調表示] は現在のタブだけで 1 つの単語を目立たせます。',
  'Find text in the scrollback': 'スクロールバック内のテキストを検索する',
  'Find searches the current tab\'s screen and scrollback. Clear Scrollback empties it.':
    '検索は現在のタブの画面とスクロールバックを対象にします。[スクロールバックを消去] で中身を空にします。',
  'Keyboard mapping': 'キー マッピング',
  'Key Mapping changes what a key sends, for example Backspace or Alt as Meta. Menu shortcuts are listed next to each command in this search.':
    'キー マッピングでは、Backspace や Alt を Meta として扱うなど、キーが送る内容を変更します。メニューのショートカットは、この検索の各コマンドの横に表示されます。',
  'Colors, fonts and language': '色、フォント、言語',
  'Appearance sets the terminal color scheme, the app theme and the interface language; use New Scheme or Edit there to make your own colors. Font, font size, spacing and colors for one session are on its Terminal page; Default Session sets them for new sessions.':
    '[外観] では端末の配色、アプリのテーマ、表示言語を設定します。[新しい配色] や [編集] で独自の色も作れます。セッションごとのフォント、フォント サイズ、間隔、配色は [端末] ページで、新しいセッションの既定値は [既定のセッション] で設定します。',
  'Tabs and tiled layouts': 'タブと並べて表示',
  'Show sessions as tabs or tile them side by side, stacked or in a grid from the View menu. Save the open tabs as a workspace to open them all again later.':
    '[表示] メニューで、セッションをタブ表示にするか、左右・上下・グリッドに並べて表示します。開いているタブをワークスペースとして保存すると、後でまとめて開き直せます。',
  'Telnet, serial and other connections': 'Telnet、シリアルなどの接続',
  'Choose the protocol on a session\'s Connection page: SSH2, Telnet, RLogin, Raw TCP, Serial, Local shell, Remote Desktop, TN3270 or FTP.':
    'プロトコルはセッションの [接続] ページで選びます: SSH2、Telnet、RLogin、Raw TCP、シリアル、ローカル シェル、リモート デスクトップ、TN3270、FTP。',
  'Master password and locking': 'マスター パスワードとロック',
  'A master password protects saved passwords with a password of your own. Lock a tab or all tabs to stop typing into them until you unlock them.':
    'マスター パスワードは、保存したパスワードを自分で決めたパスワードで保護します。タブまたはすべてのタブをロックすると、ロックを解除するまで入力できなくなります。',
  'Import and export settings': '設定のインポートとエクスポート',
  'Export saves your sessions and settings to a file without passwords. Import reads such a file, or your OpenSSH config, on another computer.':
    'エクスポートでは、セッションと設定をパスワードを除いてファイルに保存します。インポートでは、そのファイルや OpenSSH の設定を別のコンピューターで読み込みます。',
  'Command line': 'コマンド ライン',
  'The keysgate command lists sessions, runs a command or script over SSH and copies files with SFTP, using your saved sessions, without opening a window.':
    'keysgate コマンドは、保存したセッションを使って、ウィンドウを開かずにセッションの一覧表示、SSH でのコマンドやスクリプトの実行、SFTP でのファイルのコピーを行います。',
  'Portable mode': 'ポータブル モード',
  'Put a file named "portable" next to the program to keep settings in a "data" folder beside it. Open Settings Folder shows where settings are kept.':
    'プログラムと同じ場所に「portable」という名前のファイルを置くと、設定がその横の「data」フォルダーに保存されます。[設定フォルダーを開く] で保存場所を確認できます。',
  'Updates': '更新',
  'Check for Updates looks for a newer release and asks before downloading it.':
    '[更新の確認] は新しいリリースを探し、ダウンロードする前に確認します。',

  // ----- color scheme editor -----
  'New Scheme': '新しい配色', 'Customize a Copy': 'コピーをカスタマイズ', 'New Color Scheme': '新しい配色', 'Edit Color Scheme': '配色の編集', 'Delete Color Scheme': '配色の削除',
  'Text': '文字', 'Background': '背景', 'Cursor': 'カーソル', 'Selection': '選択範囲', 'Selection opacity': '選択範囲の不透明度',
  'Normal colors': '標準の色', 'Bright colors': '明るい色', 'Preview': 'プレビュー',
  'Black': '黒', 'Red': '赤', 'Green': '緑', 'Yellow': '黄', 'Blue': '青', 'Magenta': 'マゼンタ', 'Cyan': 'シアン', 'White': '白',
  'Bright black': '明るい黒', 'Bright red': '明るい赤', 'Bright green': '明るい緑', 'Bright yellow': '明るい黄', 'Bright blue': '明るい青',
  'Bright magenta': '明るいマゼンタ', 'Bright cyan': '明るいシアン', 'Bright white': '明るい白',

  // ----- LARP mode -----
  'LARP Mode': 'LARP モード', 'Start LARP Mode': 'LARP モードを開始',
  'Simulated output for fun. Nothing here is real. Press Esc to exit.': 'お遊び用の模擬出力です。表示内容はすべて架空です。Esc で終了します。',
  'LARP mode': 'LARP モード',
  'Choose the LARP color scheme in Appearance and a LARP Mode menu appears next to Help. It fills the window with made-up logs for fun; nothing it shows is real. Press Esc to leave.':
    '[外観] で LARP 配色を選ぶと、[ヘルプ] の隣に [LARP モード] メニューが表示されます。ウィンドウいっぱいに架空のログを流すお遊び機能で、表示内容はすべて実在しません。Esc で終了します。',
};
