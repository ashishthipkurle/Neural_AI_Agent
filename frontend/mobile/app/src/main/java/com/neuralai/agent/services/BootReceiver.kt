package com.neuralai.agent.services

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        if (action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            try {
                val fgIntent = Intent(context, AgentForegroundService::class.java)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(fgIntent)
                } else {
                    context.startService(fgIntent)
                }
            } catch (e: Exception) {
                Log.w("BootReceiver", "Could not start AgentForegroundService: ${e.message}")
            }

            val prefs = context.getSharedPreferences("neural_settings", Context.MODE_PRIVATE)
            val wakeEnabled = prefs.getBoolean("wake_mic_enabled", true)
            val micGranted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            if (wakeEnabled && micGranted) {
                try {
                    val wakeIntent = Intent(context, WakeWordService::class.java).apply {
                        putExtra("quiet_restart", true)
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        context.startForegroundService(wakeIntent)
                    } else {
                        context.startService(wakeIntent)
                    }
                } catch (e: Exception) {
                    Log.w("BootReceiver", "Could not start WakeWordService on boot: ${e.message}")
                }
            }
        }
    }
}
