"""
NEURAL Text_to_Speech Engine (Edge TTS + Fallback).

Primary Engine: Microsoft Edge Neural TTS (Cloud, High Quality)
Secondary Engine: Piper Neural TTS (Local, Medium Quality)
Fallback Engine: pyttsx3 (System, Robotic)

Features:
- Natural, human-like voice (Emma/Jenny)
- Prosody & Emotion modulation
- Async generation (wrapped for sync usage)
- Resilient fallback chain
"""

import logging
import os
import subprocess
import time
import tempfile
import threading
import asyncio
from typing import Optional

# Audio Libraries
try:
    import sounddevice as sd
    import soundfile as sf
except ImportError:
    sd = None
    sf = None

try:
    from playsound import playsound
    PLAYSOUND_AVAILABLE = True
except ImportError:
    PLAYSOUND_AVAILABLE = False

# Local Modules
try:
    from agent.voice.emotion_controller import (
        EmotionController, Emotion, EmotionSettings, EMOTION_PROFILES
    )
except ImportError:
    EmotionController = None
    EMOTION_PROFILES = {}

try:
    import edge_tts
    EDGE_TTS_AVAILABLE = True
except ImportError:
    EDGE_TTS_AVAILABLE = False

try:
    from agent.voice.prosody_processor import ProsodyProcessor
except ImportError:
    ProsodyProcessor = None


# Chatterbox disabled for RAM/startup efficiency (Piper is primary local neural voice)
CHATTERBOX_AVAILABLE = False
ChatterboxTTS = None


class TextToSpeech:
    """
    Production-Ready Neural TTS Engine.
    
    Priority:
    1. Edge Neural TTS (Online, Human-like)
    2. Chatterbox TTS (Local, High Quality)
    3. Piper TTS (Local, Medium Quality)
    4. pyttsx3 (Offline, Robotic)
    """
    
    # Edge TTS Configuration
    EDGE_VOICE = "en-GB-RyanNeural" # Consistent British male fallback if Piper is unavailable
    DEFAULT_LENGTH_SCALE = 0.88     # Crisp, lively conversational cadence (faster than 1.05, unhurried vs 0.78)
    
    def __init__(self, piper_path="piper/piper.exe", model_path="piper/en_GB-alan-medium.onnx", length_scale: float = None):
        self.logger = logging.getLogger("TTS")
        self.piper_path = piper_path
        self.model_path = model_path
        self.length_scale = self.DEFAULT_LENGTH_SCALE if length_scale is None else float(length_scale)
        self._stop_event = threading.Event()
        
        # State
        self.use_fallback_only = False
        
        # Check components
        self._check_piper()
        
        # Prosody
        self.prosody = ProsodyProcessor() if ProsodyProcessor else None
        

        # Init emergency fallback
        self._init_fallback()
        
        # Chatterbox (Local Neurual)
        self.chatterbox = None
        if CHATTERBOX_AVAILABLE:
            try:
                # Initialize with default settings (CPU/CUDA auto-detect)
                # Note: First run will download models (~1GB)
                import torch
                device = "cuda" if torch.cuda.is_available() else "cpu"
                self.logger.info(f"Loading Chatterbox TTS on {device}...")
                # self.chatterbox = ChatterboxTTS.from_pretrained(device)
                # self.logger.info("Chatterbox TTS Loaded.")
                self.logger.warning("Chatterbox TTS disabled (stability)")
            except Exception as e:
                self.logger.error(f"Failed to load Chatterbox: {e}")
        
        if not EDGE_TTS_AVAILABLE:
            self.logger.warning("Edge TTS library not installed (pip install edge-tts).")
        
        primary_desc = f"Piper ({self.model_path})" if self.has_piper else f"EdgeTTS ({self.EDGE_VOICE})"
        self.logger.info(f"TTS Engine Initialized. Primary: {primary_desc}")
        if PLAYSOUND_AVAILABLE:
            self.logger.info("Audio Playback: playsound (Native)")
        else:
             self.logger.info("Audio Playback: PowerShell (Fallback)")

    def _check_piper(self):
        """Check availability of Piper (Secondary)."""
        self.has_piper = False
        if os.path.exists(self.piper_path):
             # Check model
            if os.path.exists(self.model_path):
                self.has_piper = True
            else:
                # Try glob
                import glob
                onnx = glob.glob("piper/*.onnx")
                if onnx:
                    self.model_path = onnx[0]
                    self.has_piper = True
        
        if self.has_piper:
            self.logger.info(f"secondary: Piper enabled ({self.model_path})")
        else:
            self.logger.warning("secondary: Piper NOT available.")

    def _init_fallback(self):
        """Initialize pyttsx3 (Tertiary)."""
        try:
            import pyttsx3
            # Test init
            e = pyttsx3.init()
            del e
        except Exception as e:
            self.logger.error(f"pyttsx3 init failed: {e}")

    def stop(self):
        """Stop active speech playback immediately."""
        self._stop_event.set()
        if sd:
            try:
                sd.stop()
            except Exception:
                pass

    def speak(self, text: str, emotion: str = "neutral", wait: bool = True, on_level_callback=None):
        """
        Speak text with best available engine.
        
        Args:
           text: Raw text.
           emotion: Emotional context key.
           wait: Block until finished (highly recommended).
           on_level_callback: Optional callback(rms: float, spectrum: list[int]) during playback.
        """
        if not text:
            return

        self._stop_event.clear()
        self.logger.info(f"🗣 Speaking ({emotion}): {text[:60]}")

        # Clean text for TTS (remove markdown symbols, turn dashes/semicolons into natural pauses)
        import re
        clean_text = text.replace("—", ", ").replace(" – ", ", ").replace("; ", ". ").replace(": ", ", ")
        clean_text = re.sub(r'[*_#~`\[\]]', '', clean_text)
        # Keep natural pause/intonation punctuation (.,!?' "-)
        clean_text = re.sub(r'[^\w\s.,!?\'"-]', ' ', clean_text)
        # Fix multiple spaces
        clean_text = re.sub(r'\s+', ' ', clean_text).strip()
        # Remove space before punctuation (which can cause TTS to read the punctuation's name)
        clean_text = re.sub(r'\s+([.,!?])', r'\1', clean_text)

        if not clean_text:
            return

        # 1. Get Emotion Settings
        settings = None
        if EMOTION_PROFILES and Emotion:
            try:
                em_enum = Emotion(emotion.lower())
                settings = EMOTION_PROFILES.get(em_enum)
            except:
                pass
        
        # 2. Prosody Processing
        processed_text = clean_text
        if self.prosody:
            processed_text = self.prosody.process(clean_text, settings)
        
        # 3. Try Engines in priority order
        # Priority 1: Piper (Local Neural - instant offline male Ryan voice, zero 403 failures)
        if self.has_piper:
            try:
                self._speak_piper(processed_text, settings, on_level_callback=on_level_callback)
                return
            except Exception as e:
                self.logger.error(f"Piper failed: {e}")

        # Priority 2: Chatterbox (Local Neural)
        if self.chatterbox and not self.use_fallback_only:
             try:
                self._speak_chatterbox(processed_text, settings)
                return
             except Exception as e:
                self.logger.error(f"Chatterbox attempt failed: {e}")

        # Priority 3: Edge TTS (Online male voice fallback)
        if EDGE_TTS_AVAILABLE and not self.use_fallback_only:
            try:
                success = self._speak_edge(processed_text, settings)
                if success:
                    return
            except Exception as e:
                self.logger.error(f"Edge TTS failed: {e}")
        
        # Priority 4: System (Robotic)
        self._speak_system(text, settings)

    def _speak_edge(self, text: str, settings) -> bool:
        """
        Execute Edge TTS generation and playback.
        Returns True if successful.
        """
        try:
            # Map settings to Edge parameters (~+15% base speed for brisk British cadence)
            base_speed_pct = int(round((1.0 / self.length_scale - 1.0) * 100)) if self.length_scale > 0 else 15
            speed_mod = settings.speed_modifier if settings else 1.0
            speed_pct = base_speed_pct + int((speed_mod - 1.0) * 100)
            rate = f"+{speed_pct}%" if speed_pct >= 0 else f"{speed_pct}%"
            volume = "+0%"
            pitch = "+0Hz"
            
            if settings:
                vol_pct = int((settings.volume_modifier - 1.0) * 100)
                volume = f"+{vol_pct}%" if vol_pct >= 0 else f"{vol_pct}%"
            
            # Generate to temp file (MP3)
            fp = tempfile.NamedTemporaryFile(suffix=".mp3", delete=False)
            fp.close()
            output_file = fp.name
            
            # Wrapper to run async generator
            def _run_async():
                async def _gen():
                    communicate = edge_tts.Communicate(text, self.EDGE_VOICE, rate=rate, volume=volume, pitch=pitch)
                    await communicate.save(output_file)
                asyncio.run(_gen())

            t = threading.Thread(target=_run_async)
            t.start()
            t.join(timeout=60) # Increased to 60s to prevent premature timeout
            
            if t.is_alive():
                self.logger.error("Edge TTS timeout (Generation)")
                return False
            
            if not os.path.exists(output_file) or os.path.getsize(output_file) == 0:
                self.logger.error("Edge TTS produced empty file")
                return False
            
            self.logger.info(f"Audio generated ({os.path.getsize(output_file)} bytes). Playing...")
            
            # Playback
            if PLAYSOUND_AVAILABLE:
                try:
                    playsound(output_file)
                    # self.logger.info("Playback finished (playsound).")
                except Exception as ps_e:
                    self.logger.warning(f"playsound failed: {ps_e}. Trying PowerShell...")
                    self._play_mp3_windows(output_file)
            else:
                self._play_mp3_windows(output_file)
            
            # Cleanup
            try:
                os.remove(output_file)
            except:
                pass
                
            return True

        except Exception as e:
            self.logger.warning(f"Edge TTS attempt error: {e}")
            return False

    def _play_mp3_windows(self, file_path):
        """Play MP3 using Windows Media Player COM object (via PowerShell)."""
        # Added timeout logic to prevent hanging
        ps_script = f"""
        $w = New-Object -ComObject WMPlayer.OCX
        $w.settings.autoStart = $True
        $w.settings.volume = 100
        $w.URL = '{file_path}'
        $start = Get-Date
        while ($w.playState -ne 1) {{ 
            Start-Sleep -Milliseconds 100 
            if ((Get-Date) - $start -gt (New-TimeSpan -Seconds 15)) {{ break }}
        }}
        """
        cmd = ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_script]
        startupinfo = subprocess.STARTUPINFO()
        startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        
        try:
            subprocess.run(cmd, startupinfo=startupinfo, timeout=15)
        except subprocess.TimeoutExpired:
            self.logger.error("PowerShell playback timed out.")
        except Exception as e:
            self.logger.error(f"PowerShell playback error: {e}")

    def synthesise_wav_bytes(self, text: str, length_scale: float = None) -> bytes:
        """Synthesise text to WAV bytes using local Piper male voice."""
        if not self.has_piper or not text or not text.strip():
            return b""
        effective_scale = self.length_scale if length_scale is None else float(length_scale)
        fp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        temp_wav = fp.name
        fp.close()
        try:
            cmd = [
                self.piper_path,
                "--model", self.model_path,
                "--output_file", temp_wav,
                "--length_scale", f"{effective_scale:.2f}",
                "--noise_scale", "0.70",
                "--noise_w", "0.86",
                "--sentence_silence", "0.24",
            ]
            startupinfo = subprocess.STARTUPINFO()
            startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            process = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                startupinfo=startupinfo,
                encoding='utf-8',
            )
            process.communicate(input=text)
            if process.returncode == 0 and os.path.exists(temp_wav):
                with open(temp_wav, "rb") as f:
                    return f.read()
            return b""
        finally:
            try:
                if os.path.exists(temp_wav):
                    os.remove(temp_wav)
            except Exception:
                pass

    def _speak_piper(self, text: str, settings, on_level_callback=None):
        """Execute Piper TTS and stream live amplitude + 42-band spectrum while playing."""
        if not self.has_piper:
            raise Exception("Piper not configured")

        length_scale = self.length_scale
        noise_scale = 0.68
        noise_w = 0.84
        sentence_silence = 0.24
        if settings and settings.speed_modifier:
            length_scale = max(0.83, min(1.02, self.length_scale / settings.speed_modifier))
            if settings.speed_modifier > 1.0:
                noise_scale = 0.74
                noise_w = 0.90
            elif settings.speed_modifier < 0.95:
                noise_scale = 0.62
                noise_w = 0.80
                sentence_silence = 0.30

        fp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        temp_wav = fp.name
        fp.close()

        cmd = [
            self.piper_path,
            "--model", self.model_path,
            "--output_file", temp_wav,
            "--length_scale", f"{length_scale:.2f}",
            "--noise_scale", f"{noise_scale:.2f}",
            "--noise_w", f"{noise_w:.2f}",
            "--sentence_silence", f"{sentence_silence:.2f}",
        ]

        startupinfo = subprocess.STARTUPINFO()
        startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW

        process = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, startupinfo=startupinfo, encoding='utf-8')
        process.communicate(input=text)

        if process.returncode == 0 and os.path.exists(temp_wav):
            try:
                if sd and sf:
                    import numpy as np
                    data, fs = sf.read(temp_wav, dtype='float32')
                    total_samples = len(data)
                    duration_s = total_samples / float(fs) if fs > 0 else 0.0
                    sd.play(data, fs)
                    play_start = time.perf_counter()

                    while True:
                        if self._stop_event.is_set():
                            sd.stop()
                            break
                        elapsed = time.perf_counter() - play_start
                        if elapsed >= duration_s:
                            break
                        if on_level_callback and total_samples > 0:
                            idx = int(elapsed * fs)
                            win = max(256, min(2048, int(fs * 0.045)))
                            chunk = data[idx:min(total_samples, idx + win)]
                            if len(chunk) > 0:
                                rms = float(np.sqrt(np.mean(np.square(chunk))))
                                rms_norm = min(1.0, rms * 3.5)
                                # Compute 42 spectral bins matching GlobeEngine bins 0..41
                                padded = chunk if len(chunk) >= 256 else np.pad(chunk, (0, 256 - len(chunk)))
                                mag = np.abs(np.fft.rfft(padded * np.hanning(len(padded))))
                                # Map first 64 frequency buckets into 42 bins scaled 0..255
                                n_use = min(len(mag), 64)
                                bins = np.interp(np.linspace(0, max(1, n_use - 1), 42), np.arange(n_use), mag[:n_use])
                                max_b = max(1e-5, float(np.max(bins)))
                                scale = min(255.0, rms_norm * 255.0 * 1.35)
                                spectrum = [int(min(255, max(0, (b / max_b) * scale))) for b in bins]
                                try:
                                    on_level_callback(rms_norm, spectrum)
                                except Exception:
                                    pass
                        time.sleep(0.04)
                    sd.wait()
            finally:
                try:
                    os.remove(temp_wav)
                except Exception:
                    pass
        else:
            try:
                if os.path.exists(temp_wav):
                    os.remove(temp_wav)
            except Exception:
                pass
            raise Exception("Piper execution failed")

    def _speak_chatterbox(self, text: str, settings):
        """Execute Chatterbox TTS (High Quality Local)."""
        if not self.chatterbox:
            raise Exception("Chatterbox not loaded")
        
        try:
            self.logger.info("Generating with Chatterbox...")
            # Determine device (simple check)
            # Default generation
            wav_tensor = self.chatterbox.generate(text)
            
            # Convert to numpy
            wav_numpy = wav_tensor.squeeze().cpu().numpy()
            sr = self.chatterbox.sr
            
            # Playback
            if sd:
                sd.play(wav_numpy, sr)
                sd.wait()
            else:
                # Fallback to file playback if sounddevice not avail
                fp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
                fp.close()
                import soundfile as sf
                sf.write(fp.name, wav_numpy, sr)
                self._play_mp3_windows(fp.name) # Renamed to _play_media_windows ideally, but works for wav
                try: os.remove(fp.name)
                except: pass
                
        except Exception as e:
            self.logger.error(f"Chatterbox generation failed: {e}")
            raise e

    def _speak_system(self, text: str, settings):
        """Fallback to robotic system voice."""
        self.logger.warning("Fallback: using pyttsx3")
        try:
             import multiprocessing
             rate = 200
             if settings:
                 rate = int(200 * settings.speed_modifier)
             
             p = multiprocessing.Process(target=_run_pyttsx3, args=(text, rate))
             p.start()
             p.join()
        except:
            pass

def _run_pyttsx3(text, rate):
    try:
        import pyttsx3
        e = pyttsx3.init()
        e.setProperty('rate', rate)
        e.say(text)
        e.runAndWait()
    except:
        pass
