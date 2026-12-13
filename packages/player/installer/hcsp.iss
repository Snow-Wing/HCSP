; HCSP Player 安装包
; 设计前提：静默播放器，没有主窗口。开始菜单里有快捷方式，但点它什么也不会发生 ——
; 这是正常态，不是装坏了（见 HCSP-播放器-技术路线.md §3）。入口只有 .hcsp 文件关联。

#define AppName "HCSP Player"
#include "_version.iss"
#define AppExe "HCSPPlayer.exe"
#define AppId "{{7C4E1F62-9B3A-4D18-9E45-2F6A8C1B7D03}"

[Setup]
AppId={#AppId}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=HCSP
VersionInfoVersion={#AppVersion}

; 默认装进 Program Files，允许改目录；不提供"仅为我安装"——多一个选项就多一次犹豫
DefaultDirName={autopf}\HCSP Player
PrivilegesRequired=admin
DisableDirPage=no
DisableProgramGroupPage=yes
UsePreviousAppDir=yes

; 开始菜单组固定，不让选
DefaultGroupName=HCSP Player

OutputDir=..\release
OutputBaseFilename=HCSP-Player-Setup-{#AppVersion}
SetupIconFile=..\..\icons\app-icon.ico
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}

Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "chinesesimp"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Files]
Source: "..\build\app\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
; 0.1.6 起裁掉了这些运行时文件。覆盖安装时要把旧版留下的删掉，
; 否则升级后的目录还是原来的大小（安装包小了，装机体积没小）。
Type: files; Name: "{app}\dxcompiler.dll"
Type: files; Name: "{app}\vk_swiftshader.dll"
Type: files; Name: "{app}\vk_swiftshader_icd.json"
Type: files; Name: "{app}\vulkan-1.dll"
Type: files; Name: "{app}\LICENSES.chromium.html"

[Icons]
; 只建开始菜单项。不建桌面快捷方式：老师是从课件文件进，不是从图标进
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"; IconFilename: "{app}\{#AppExe}"

[Registry]
; .hcsp → HCSP.Package
Root: HKA; Subkey: "Software\Classes\.hcsp"; ValueType: string; ValueName: ""; ValueData: "HCSP.Package"; Flags: uninsdeletevalue
Root: HKA; Subkey: "Software\Classes\.hcsp"; ValueType: string; ValueName: "Content Type"; ValueData: "application/vnd.hcsp+zip"; Flags: uninsdeletevalue

Root: HKA; Subkey: "Software\Classes\HCSP.Package"; ValueType: string; ValueName: ""; ValueData: "HCSP 课件"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\HCSP.Package"; ValueType: string; ValueName: "FriendlyTypeName"; ValueData: "HCSP 课件"
Root: HKA; Subkey: "Software\Classes\HCSP.Package\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\hcsp-file.ico,0"
Root: HKA; Subkey: "Software\Classes\HCSP.Package\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#AppExe}"" ""%1"""

; 让资源管理器把 .hcsp 显示成"HCSP 课件"
Root: HKA; Subkey: "Software\Classes\.hcsp\OpenWithProgids"; ValueType: none; ValueName: "HCSP.Package"; Flags: uninsdeletevalue

[UninstallDelete]
; 只清解压缓存。%APPDATA%\HCSP Player 里还有窗口状态，留着无害
Type: filesandordirs; Name: "{userappdata}\HCSP Player\cache"

[Run]
; 装完不自动启动：无参数启动会立刻退出，看起来像装失败了
