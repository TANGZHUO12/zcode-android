# ZCode Poppler static dependency link hook (CMake CMAKE_PROJECT_INCLUDE).
# Fontconfig and Expat are built as static PIC libraries in this run's private prefix.
# CMake's FindFontconfig creates Fontconfig::Fontconfig with only libfontconfig.a;
# append expat + freetype (+ m, z) after it and pin $ORIGIN RUNPATH without build-tree paths.

function(_zcode_append_deterministic_compile_flags dir)
  # PopplerDefaults/PopplerMacros clears CMAKE_CXX_FLAGS and injects -g for Release.
  # Appending -g0 + prefix maps on each real target puts them AFTER directory/target flags.
  get_property(_targets DIRECTORY "${dir}" PROPERTY BUILDSYSTEM_TARGETS)
  foreach(_target IN LISTS _targets)
    get_target_property(_imported "${_target}" IMPORTED)
    get_target_property(_type "${_target}" TYPE)
    if(NOT _imported AND (_type STREQUAL "EXECUTABLE" OR _type STREQUAL "STATIC_LIBRARY" OR _type STREQUAL "SHARED_LIBRARY" OR _type STREQUAL "MODULE_LIBRARY" OR _type STREQUAL "OBJECT_LIBRARY"))
      set(_opts -g0)
      if(DEFINED ZCODE_RUN_ROOT AND NOT "${ZCODE_RUN_ROOT}" STREQUAL "")
        list(APPEND _opts "-ffile-prefix-map=${ZCODE_RUN_ROOT}=/zcode-build" "-fdebug-prefix-map=${ZCODE_RUN_ROOT}=/zcode-build")
      endif()
      target_compile_options("${_target}" PRIVATE ${_opts})
    endif()
  endforeach()
  get_property(_subs DIRECTORY "${dir}" PROPERTY SUBDIRECTORIES)
  foreach(_sub IN LISTS _subs)
    _zcode_append_deterministic_compile_flags("${_sub}")
  endforeach()
endfunction()

function(_zcode_poppler_static_link_hook)
  foreach(_lib IN ITEMS "${ZCODE_FONTCONFIG_A}" "${ZCODE_EXPAT_A}" "${ZCODE_FREETYPE_A}")
    if("${_lib}" STREQUAL "" OR NOT EXISTS "${_lib}")
      message(FATAL_ERROR "ZCode Poppler link hook: missing static archive '${_lib}'")
    endif()
  endforeach()

  if(NOT TARGET Fontconfig::Fontconfig)
    message(FATAL_ERROR "ZCode Poppler link hook: Fontconfig::Fontconfig target missing")
  endif()
  if(NOT TARGET poppler)
    message(FATAL_ERROR "ZCode Poppler link hook: poppler target missing")
  endif()

  set_target_properties(Fontconfig::Fontconfig PROPERTIES
    IMPORTED_LOCATION "${ZCODE_FONTCONFIG_A}"
    INTERFACE_INCLUDE_DIRECTORIES "${ZCODE_FONTCONFIG_INCLUDE}"
  )
  foreach(_cfg RELEASE DEBUG RELWITHDEBINFO MINSIZEREL)
    set_target_properties(Fontconfig::Fontconfig PROPERTIES
      IMPORTED_LOCATION_${_cfg} "${ZCODE_FONTCONFIG_A}"
    )
  endforeach()

  get_target_property(_fc_iface Fontconfig::Fontconfig INTERFACE_LINK_LIBRARIES)
  if(NOT _fc_iface)
    set(_fc_iface "")
  endif()
  list(APPEND _fc_iface "${ZCODE_EXPAT_A}" "${ZCODE_FREETYPE_A}" m z)
  set_target_properties(Fontconfig::Fontconfig PROPERTIES
    INTERFACE_LINK_LIBRARIES "${_fc_iface}"
  )

  foreach(_target poppler pdftotext pdftoppm pdfinfo)
    if(TARGET ${_target})
      set_target_properties(${_target} PROPERTIES
        BUILD_WITH_INSTALL_RPATH TRUE
        BUILD_RPATH "\$ORIGIN"
        INSTALL_RPATH "\$ORIGIN"
        INSTALL_RPATH_USE_LINK_PATH FALSE
      )
    endif()
  endforeach()

  if(DEFINED ZCODE_RUN_ROOT AND NOT "${ZCODE_RUN_ROOT}" STREQUAL "")
    _zcode_append_deterministic_compile_flags("${CMAKE_SOURCE_DIR}")
  endif()

  message(STATUS "ZCode Poppler link hook: static fontconfig pinned; interface tail = ${_fc_iface}")
endfunction()

cmake_language(DEFER CALL _zcode_poppler_static_link_hook)
