package com.smartview.player.ui.dialogs

import android.app.AlertDialog
import android.content.Context
import android.view.LayoutInflater
import android.view.View
import com.smartview.player.R
import com.smartview.player.data.security.SettingsRepository
import com.smartview.player.databinding.DialogPinBinding

object PinDialog {

    fun showSetPin(context: Context, settings: SettingsRepository, onSaved: () -> Unit) {
        val binding = DialogPinBinding.inflate(LayoutInflater.from(context))
        binding.txtPinTitle.setText(R.string.pin_set_title)
        val dialog = AlertDialog.Builder(context, R.style.SmartView_Dialog)
            .setView(binding.root)
            .create()

        binding.btnPinCancel.setOnClickListener { dialog.dismiss() }
        binding.btnPinConfirm.setOnClickListener {
            val pin = binding.edtPin.text?.toString()?.trim().orEmpty()
            if (pin.length != 4 || !pin.all { it.isDigit() }) {
                binding.txtPinError.visibility = View.VISIBLE
                binding.txtPinError.setText(R.string.pin_length_hint)
                return@setOnClickListener
            }
            settings.setParentalPin(pin)
            settings.parentalEnabled = true
            dialog.dismiss()
            onSaved()
        }
        dialog.show()
        binding.edtPin.requestFocus()
    }

    fun showVerifyPin(context: Context, settings: SettingsRepository, onVerified: () -> Unit) {
        val binding = DialogPinBinding.inflate(LayoutInflater.from(context))
        binding.txtPinTitle.setText(R.string.pin_enter_title)
        val dialog = AlertDialog.Builder(context, R.style.SmartView_Dialog)
            .setView(binding.root)
            .create()

        binding.btnPinCancel.setOnClickListener { dialog.dismiss() }
        binding.btnPinConfirm.setOnClickListener {
            val pin = binding.edtPin.text?.toString()?.trim().orEmpty()
            if (!settings.verifyParentalPin(pin)) {
                binding.txtPinError.visibility = View.VISIBLE
                binding.txtPinError.setText(R.string.pin_wrong)
                binding.edtPin.setText("")
                return@setOnClickListener
            }
            dialog.dismiss()
            onVerified()
        }
        dialog.show()
        binding.edtPin.requestFocus()
    }
}
