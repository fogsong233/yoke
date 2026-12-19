package com.arteam.node.app

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider

/**
 * Minimal ViewModelProvider.Factory helper requiring zero extra lifecycle-viewmodel-compose artifacts.
 */
internal inline fun <reified VM : ViewModel> singleViewModelFactory(
    crossinline create: () -> VM,
): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <T : ViewModel> create(modelClass: Class<T>): T {
        require(modelClass.isAssignableFrom(VM::class.java)) { "Unknown ViewModel class: $modelClass" }
        return create() as T
    }
}
