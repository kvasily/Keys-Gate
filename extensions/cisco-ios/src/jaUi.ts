// Japanese for the extension's own interface text (see jaIos.ts for the command reference).
export const jaUi: Record<string, string> = {
  // manifest
  'Cisco IOS': 'Cisco IOS',
  'Help for configuring Cisco IOS routers and switches: what the screen shows and which mode you are in, the command at the cursor, and a command reference with step-by-step tasks.': 'Cisco IOS のルーターやスイッチの設定ヘルプです。画面に表示されている内容と現在のモード、カーソル位置のコマンド、手順付きのコマンド解説集を提供します。',
  'What Am I Looking At?': 'これは何?',
  'Explains the mode you are in and each line on the terminal screen, with colors for what is working and what is not.': '現在のモードと端末画面の各行を、正常な箇所と問題のある箇所を色分けして説明します。',
  'Look Up IOS Command': 'IOS コマンドを調べる',
  'Explains the Cisco IOS command at the cursor or in the selection, even when shortened, for the mode the prompt shows.': 'カーソル位置または選択範囲の Cisco IOS コマンドを、省略形でも、プロンプトが示すモードに合わせて説明します。',
  'IOS Command Help': 'IOS コマンド ヘルプ',
  'A reference of commands for configuring Cisco IOS routers and switches, with examples and step-by-step tasks.': 'Cisco IOS のルーターやスイッチを設定するコマンドの解説集です。例と手順付きの作業も載っています。',
  'Show or Hide Mode Badge': 'モード バッジの表示/非表示',
  'Shows or hides the badge with the current mode at the top right of the terminal.': '端末の右上に現在のモードを示すバッジを表示または非表示にします。',
  // command help
  'Cisco IOS commands': 'Cisco IOS コマンド',
  'Type a command or a word, for example: sh ip int br, trunk or ospf': 'コマンドや語句を入力 (例: sh ip int br、trunk、ospf)',
  'Search commands': 'コマンドを検索', 'Mode': 'モード', 'Any mode': 'すべてのモード', 'Copied': 'コピーしました', 'Insert': '入力',
  'Types the command at the prompt without pressing Enter, so you can fill in the rest.': 'Enter を押さずにプロンプトへコマンドを入力します。続きは自分で入力できます。',
  'Copy Commands': 'コマンドをコピー', 'Commands': 'コマンド', 'Common tasks': 'よくある作業', 'From the terminal': '端末から',
  'Written for this app, not taken from Cisco documentation. Commands vary between IOS releases and models; type ? at the device\'s prompt to see exactly what it accepts.': 'このアプリのために書いたもので、Cisco の資料から取ったものではありません。コマンドは IOS のリリースや機種によって異なります。機器のプロンプトで ? を入力すると、受け付けるコマンドを正確に確認できます。',
  // what am I looking at
  'Device name': '機器名', 'Command': 'コマンド', 'Values you typed': '入力した値', 'Working': '正常', 'Needs a look': '要確認', 'Problem': '問題',
  'Message or route code': 'メッセージ/経路コード', 'The terminal is empty.': '端末に何も表示されていません。', 'You are in': '現在のモード:',
  'Commands for This Mode': 'このモードのコマンド',
  'No Cisco IOS prompt on the screen. Press Enter on the device to show the prompt, then try again.': '画面に Cisco IOS のプロンプトがありません。機器で Enter を押してプロンプトを表示してから、もう一度お試しください。',
  'Show the explanation under every line': 'すべての行の下に説明を表示',
  'Click a line to show what it means; click a command to open its help. Lines are read from the screen; scroll the terminal to look at other output.': '行をクリックすると意味を表示し、コマンドをクリックするとそのヘルプを開きます。行は画面から読み取るので、ほかの出力を見るには端末をスクロールしてください。',
  'What am I looking at? Explains the mode you are in and each line on the screen.': 'これは何? 現在のモードと画面の各行を説明します。',
};
