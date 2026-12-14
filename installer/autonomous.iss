#ifndef AppVersion
  #define AppVersion "1.0.10"
#endif

[Setup]
AppId={{8F3C2A1E-6B7D-4E59-9A21-3C5D7E8F9B10}
AppName=Autonomous
AppVersion={#AppVersion}
AppPublisher=MeshRuby
AppPublisherURL=https://meshruby.net
AppCopyright=Copyright (C) MeshRuby
VersionInfoVersion={#AppVersion}
VersionInfoProductVersion={#AppVersion}
VersionInfoTextVersion={#AppVersion}
VersionInfoProductTextVersion={#AppVersion}
VersionInfoCompany=MeshRuby
VersionInfoProductName=Autonomous
VersionInfoDescription=Autonomous Setup
VersionInfoCopyright=Copyright (C) MeshRuby
DefaultDirName={autopf}\Autonomous
DefaultGroupName=Autonomous
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\Autonomous.exe
UninstallDisplayName=Autonomous
OutputDir=..\out\installer
OutputBaseFilename=Autonomous-Setup-{#AppVersion}
SetupIconFile=..\assets\icon.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequiredOverridesAllowed=dialog
CloseApplications=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\out\Autonomous-win32-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Autonomous"; Filename: "{app}\Autonomous.exe"
Name: "{group}\Uninstall Autonomous"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Autonomous"; Filename: "{app}\Autonomous.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Autonomous.exe"; Description: "{cm:LaunchProgram,Autonomous}"; Flags: nowait postinstall skipifsilent
; In-app updates run Setup silently with /RELAUNCH=1: start the app again afterwards, as the user who started Setup
; (not as the elevated admin, in case Setup was elevated).
Filename: "{app}\Autonomous.exe"; Flags: nowait runasoriginaluser skipifnotsilent; Check: RelaunchRequested

[Code]
function RelaunchRequested: Boolean;
begin
  Result := ExpandConstant('{param:RELAUNCH|0}') = '1';
end;
