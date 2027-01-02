# SPDX-License-Identifier: MIT
# AI-Change: 2027-01-01-updater-window (Anthropic / Claude; self-reported)
# The window of "Update MTerm-CLI". It gets the newest code, runs update.mjs, shows what it says and turns its
# questions into buttons. Every decision stays in update.mjs; nothing is answered without a click.
# Arguments are handed to update.mjs (see the top of that file).
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase

$script:Arguments = @($args)
$script:Trial = $script:Arguments -contains '--mcp'
$node = 'C:\Program Files\nodejs\node.exe'

[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Update MTerm-CLI" Width="660" Height="620" MinWidth="560" MinHeight="480" WindowStartupLocation="CenterScreen"
        Background="#0F1420" Foreground="#E8ECF4" FontFamily="Segoe UI" FontSize="14" UseLayoutRounding="True">
  <Window.Resources>
    <Style x:Key="Card" TargetType="Border">
      <Setter Property="Background" Value="#1A2132"/><Setter Property="CornerRadius" Value="10"/><Setter Property="Padding" Value="16,12"/>
    </Style>
    <Style x:Key="Choice" TargetType="Button">
      <Setter Property="Foreground" Value="#E8ECF4"/><Setter Property="Background" Value="#252E45"/>
      <Setter Property="Padding" Value="18,10"/><Setter Property="Margin" Value="10,0,0,0"/><Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="Face" Background="{TemplateBinding Background}" CornerRadius="8" Padding="{TemplateBinding Padding}" BorderThickness="2" BorderBrush="Transparent">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Face" Property="Opacity" Value="0.85"/></Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="Face" Property="BorderBrush" Value="#FFFFFF"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>
  <Grid Margin="24">
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/><RowDefinition Height="*"/><RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>
    <StackPanel>
      <TextBlock x:Name="Heading" Text="Update MTerm-CLI" FontSize="24" FontWeight="SemiBold"/>
      <TextBlock x:Name="Status" Text="Getting the newest updater ..." Foreground="#9AA6BF" Margin="0,4,0,0" TextWrapping="Wrap"/>
    </StackPanel>
    <UniformGrid Grid.Row="1" Columns="2" Margin="0,18,0,0">
      <Border Style="{StaticResource Card}" Margin="0,0,6,0">
        <StackPanel>
          <TextBlock Text="MTerm-CLI" Foreground="#9AA6BF"/>
          <TextBlock x:Name="MainVersion" Text="..." FontSize="26" FontWeight="SemiBold"/>
        </StackPanel>
      </Border>
      <Border Style="{StaticResource Card}" Margin="6,0,0,0">
        <StackPanel>
          <TextBlock Text="Backup (Remote Desktop Commander)" Foreground="#9AA6BF"/>
          <TextBlock x:Name="BackupVersion" Text="..." FontSize="26" FontWeight="SemiBold"/>
        </StackPanel>
      </Border>
    </UniformGrid>
    <UniformGrid x:Name="Steps" Grid.Row="2" Rows="1" Margin="0,16,0,0"/>
    <Border Grid.Row="3" Style="{StaticResource Card}" Margin="0,16,0,0">
      <ScrollViewer x:Name="Scroll" VerticalScrollBarVisibility="Auto">
        <TextBlock x:Name="Messages" TextWrapping="Wrap" LineHeight="21"/>
      </ScrollViewer>
    </Border>
    <DockPanel Grid.Row="4" Margin="0,18,0,0" LastChildFill="False">
      <ProgressBar x:Name="Busy" DockPanel.Dock="Left" Width="140" Height="4" IsIndeterminate="True" Foreground="#5B8CFF" Background="#252E45" BorderThickness="0" VerticalAlignment="Center"/>
      <StackPanel x:Name="Buttons" DockPanel.Dock="Right" Orientation="Horizontal"/>
    </DockPanel>
  </Grid>
</Window>
'@

$window = [Windows.Markup.XamlReader]::Load([Xml.XmlNodeReader]::new($xaml))
$ui = @{}
foreach ($name in 'Heading', 'Status', 'MainVersion', 'BackupVersion', 'Steps', 'Scroll', 'Messages', 'Busy', 'Buttons') { $ui[$name] = $window.FindName($name) }
if ($script:Trial) { $window.Title = $ui.Heading.Text = 'Update MTerm-CLI (trial copy)' }

$brush = { param($colour) [Windows.Media.BrushConverter]::new().ConvertFromString($colour) }
$phases = [ordered]@{ download = 'Download'; test = 'Test'; confirm = 'Your OK'; switch = 'Switch'; save = 'Save record' }
$script:Dots = @{}
foreach ($key in $phases.Keys) {
  $panel = [Windows.Controls.StackPanel]::new(); $panel.Margin = '3,0'
  $bar = [Windows.Controls.Border]::new(); $bar.Height = 4; $bar.CornerRadius = 2; $bar.Background = & $brush '#252E45'
  $label = [Windows.Controls.TextBlock]::new(); $label.Text = $phases[$key]; $label.FontSize = 12; $label.Margin = '0,6,0,0'
  $label.HorizontalAlignment = 'Center'; $label.Foreground = & $brush '#9AA6BF'
  [void]$panel.Children.Add($bar); [void]$panel.Children.Add($label); [void]$ui.Steps.Children.Add($panel)
  $script:Dots[$key] = @{ Bar = $bar; Label = $label }
}

$script:Phase = $null
$script:Outcome = $null
$script:Process = $null
$script:Line = $null
$script:Stage = 'code'

function Set-Phase($name) {
  $script:Phase = $name
  $reached = $false
  foreach ($key in $phases.Keys) {
    $colour = if ($key -eq $name) { $reached = $true; '#5B8CFF' } elseif ($reached) { '#252E45' } else { '#3DBE7A' }
    $script:Dots[$key].Bar.Background = & $brush $colour
    $script:Dots[$key].Label.Foreground = & $brush $(if ($key -eq $name) { '#E8ECF4' } else { '#9AA6BF' })
  }
}

function Add-Message($text) {
  $ui.Messages.Text = if ($ui.Messages.Text) { "$($ui.Messages.Text)`n$text" } else { $text.TrimStart() }
  $ui.Scroll.ScrollToEnd()
}

function Add-Button($label, $primary, $action) {
  $button = [Windows.Controls.Button]::new()
  $button.Style = $window.FindResource('Choice'); $button.Content = $label
  if ($primary) { $button.Background = & $brush '#3B6FE0' }
  $button.Add_Click($action)
  [void]$ui.Buttons.Children.Add($button)
  $button
}

function Send-Answer($key, $label) {
  $ui.Buttons.Children.Clear(); $ui.Busy.Visibility = 'Visible'; $ui.Status.Text = "You chose: $label"
  $script:Process.StandardInput.WriteLine($key)
  $script:Process.StandardInput.Flush()
}

function Read-Event($json) {
  $message = $json | ConvertFrom-Json
  switch ($message.type) {
    'versions' {
      $ui.MainVersion.Text = $message.main
      $ui.BackupVersion.Text = if ($message.backup) { $message.backup } else { 'not set up' }
    }
    'phase' {
      Set-Phase $message.name
      $ui.Status.Text = switch ($message.name) {
        'download' { 'Downloading ...' } 'test' { 'Testing it beside the live one ...' } 'confirm' { 'Waiting for your answer' }
        'switch' { 'Switching. This goes on even if you close the window.' } 'save' { 'Saving the record on GitHub ...' }
      }
    }
    'ask' {
      $ui.Busy.Visibility = 'Hidden'; $ui.Status.Text = 'Waiting for your answer'; $ui.Buttons.Children.Clear()
      foreach ($choice in $message.choices) {
        $key = [string]$choice.key; $label = [string]$choice.label
        # No button has the keyboard: a stray Enter must not switch anything.
        [void](Add-Button $label ([bool]$choice.primary) { Send-Answer $key $label }.GetNewClosure())
      }
      [void]$window.Activate()
    }
    'outcome' { $script:Outcome = $message.kind }
  }
}

function Start-Child($file, $arguments) {
  $info = [Diagnostics.ProcessStartInfo]::new($file)
  foreach ($argument in $arguments) { $info.ArgumentList.Add($argument) }
  $info.WorkingDirectory = $PSScriptRoot
  $info.UseShellExecute = $false; $info.CreateNoWindow = $true
  $info.RedirectStandardInput = $true; $info.RedirectStandardOutput = $true
  # Nobody could see or answer a password question here, so git fails instead and the code here is used.
  $info.Environment['GIT_TERMINAL_PROMPT'] = '0'; $info.Environment['GCM_INTERACTIVE'] = 'never'
  $info.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
  $script:Process = [Diagnostics.Process]::Start($info)
  $script:Line = $script:Process.StandardOutput.ReadLineAsync()
}

# The same steps as the old .cmd file: newest main, unless this is a trial copy. Without internet the code here is used.
function Start-Updater {
  $script:Stage = 'update'
  Start-Child $node (@('update.mjs', '--window') + $script:Arguments)
}

function Complete-Run {
  $script:Stage = 'done'
  $ui.Busy.Visibility = 'Hidden'; $ui.Buttons.Children.Clear()
  $kind = if ($script:Outcome) { $script:Outcome } elseif ($script:Process.ExitCode) { 'problem' } else { 'nothing' }
  $title, $colour = switch ($kind) {
    'done' { 'All done', '#3DBE7A' } 'wait' { 'Not now. Nothing was switched.', '#E5B454' }
    'problem' { 'Something needs a look. Read the message below.', '#F26D6D' } default { 'Finished. Nothing was switched.', '#9AA6BF' }
  }
  $ui.Status.Text = $title; $ui.Status.Foreground = & $brush $colour
  # Green up to the last step it reached. A step that never ran stays grey.
  if ($kind -eq 'done' -and $script:Phase) { $script:Dots[$script:Phase].Bar.Background = & $brush '#3DBE7A' }
  $close = Add-Button 'Close' $true { $window.Close() }
  $close.IsDefault = $true; [void]$close.Focus()
  [void]$window.Activate()
}

$timer = [Windows.Threading.DispatcherTimer]::new()
$timer.Interval = [TimeSpan]::FromMilliseconds(50)
$timer.Add_Tick({
  try {
    while ($script:Line -and $script:Line.IsCompleted) {
      $text = $script:Line.Result
      if ($null -eq $text) {
        if (-not $script:Process.HasExited) { return }
        $script:Line = $null
        if ($script:Stage -eq 'code') {
          # git ran to its end: take the newest main if it has the updater, then start it.
          & git cat-file -e 'origin/main:integrations/mcp-manager/updater/update.mjs' 2>$null
          if ($LASTEXITCODE -eq 0) { & git checkout -q -B main origin/main 2>$null }
          Start-Updater
        }
        else { Complete-Run }
        return
      }
      if ($text.StartsWith('@@')) { Read-Event $text.Substring(2) }
      elseif ($text.Trim() -or $ui.Messages.Text) { Add-Message $text }
      $script:Line = $script:Process.StandardOutput.ReadLineAsync()
    }
  }
  catch {
    $script:Line = $null; $script:Outcome = 'problem'
    Add-Message "The window could not go on: $($_.Exception.Message)"
    Complete-Run
  }
})

$window.Add_Closing({
  param($sender, $closing)
  if ($script:Stage -ne 'update' -or $script:Process.HasExited) { return }
  # A switch runs in its own process, but this one still has to save the record. Keep it, out of the way.
  if ($script:Phase -in 'switch', 'save') { $closing.Cancel = $true; $window.WindowState = 'Minimized'; return }
  $script:Process.Kill($true)
})

$window.Add_ContentRendered({
  Set-Location -LiteralPath $PSScriptRoot
  try {
    if ($script:Trial) { Start-Updater } else { Start-Child 'git' @('fetch', '-q', 'origin', 'main') }
  }
  catch {
    $script:Outcome = 'problem'; Add-Message "The updater could not start: $($_.Exception.Message)"
    Complete-Run
    return
  }
  $timer.Start()
})

[void]$window.ShowDialog()
