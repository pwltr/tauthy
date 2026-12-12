import { useState, useEffect, useContext, useRef, startTransition } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import toast from 'react-hot-toast'
import { styled } from '@mui/material/styles'
import Box from '@mui/material/Box'
import FormGroup from '@mui/material/FormGroup'
import TextField from '@mui/material/TextField'
import Button from '@mui/material/Button'
import MuiAvatar from '@mui/material/Avatar'
import MuiEditIcon from '@mui/icons-material/Edit'
import DescriptionIcon from '@mui/icons-material/Description'

import { AppBarTitleContext } from '~/context'
import { createCode } from '~/utils'
import IconsModal from '~/components/modals/Icons'
import TotpFields from '~/components/TotpFields'
import { customTotp, parseTotpSettings } from '~/utils/totp'
import type { FormData } from '~/types'

const IconWrapper = styled('div')`
  display: flex;
  justify-content: center;
  margin-bottom: 1rem;
`

const Icon = styled('div')`
  border-radius: 50%;
  cursor: pointer;
  height: 70px;
  width: 70px;
  position: relative;
`

const ServiceIcon = styled('img')`
  display: block;
  height: 100%;
  width: 100%;
`

const Avatar = styled(MuiAvatar)`
  font-size: 2rem;
  height: 70px;
  width: 70px;

  svg {
    height: 35px;
    width: 35px;
  }
`

const EditIcon = styled(MuiEditIcon)(
  ({ theme }) => `
  background: ${theme.palette.text.primary};
  border-radius: 50%;
  color: ${theme.palette.background.paper};
  height: 25px;
  width: 25px;
  padding: 0.3rem;
  position: absolute;
  bottom: -3px;
  right: -3px;
`,
)

const Buttons = styled('div')`
  display: flex;
  justify-content: flex-end;
  grid-gap: 1rem;
  margin-top: 1rem;
`

const Create = () => {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { setAppBarTitle } = useContext(AppBarTitleContext)
  const [isValid, setIsValid] = useState(false)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const [openIconsModal, setOpenIconsModal] = useState(false)
  const [form, setForm] = useState<FormData>({
    name: '',
    issuer: '',
    group: '',
    secret: '',
    icon: '',
  })
  const settingsValid =
    !form.totp ||
    Boolean(parseTotpSettings(form.totp.algorithm, form.totp.digits, form.totp.period))

  useEffect(() => {
    setAppBarTitle(t('create.pageTitle'))
  }, [])

  const onIconClick = (icon: string) => {
    setForm((formData) => ({ ...formData, icon }))
  }

  const onChange = (key: keyof FormData, value: string) => {
    const formData = { ...form, [key]: value }
    setForm(formData)

    // validate non-urgently
    startTransition(() => {
      if (!formData.name || !formData.secret) {
        setIsValid(false)
      } else {
        setIsValid(true)
      }
    })
  }

  const onSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (inFlight.current || !isValid || !settingsValid) return
    inFlight.current = true
    setBusy(true)
    try {
      await createCode(form)
      navigate(-1)
    } catch {
      toast.error(t('edit.saveFailed'))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const getIcon = () => {
    if (form.icon) {
      return <ServiceIcon src={`data:image/svg+xml;base64,${form.icon}`} alt="" />
    }

    if (form.name) {
      return <Avatar>{form.name.charAt(0).toUpperCase()}</Avatar>
    }

    return (
      <Avatar>
        <DescriptionIcon />
      </Avatar>
    )
  }

  return (
    <>
      <Box sx={{ p: 4, overflowY: 'auto', minHeight: 0 }}>
        <IconWrapper>
          <Icon onClick={() => setOpenIconsModal(true)}>
            {getIcon()}

            <div title={t('create.editIcon')}>
              <EditIcon />
            </div>
          </Icon>
        </IconWrapper>

        <form onSubmit={onSubmit}>
          <FormGroup row>
            <TextField
              label={t('create.name')}
              variant="filled"
              size="small"
              fullWidth
              margin="normal"
              autoComplete="off"
              onChange={(event) => onChange('name', event.target.value)}
            />
            <TextField
              label={t('create.issuer')}
              variant="filled"
              size="small"
              fullWidth
              margin="normal"
              onChange={(event) => onChange('issuer', event.target.value)}
            />
            <TextField
              label={t('create.group')}
              variant="filled"
              size="small"
              fullWidth
              margin="normal"
              onChange={(event) => onChange('group', event.target.value)}
            />
            <TextField
              label={t('create.secret')}
              variant="filled"
              size="small"
              fullWidth
              margin="normal"
              autoComplete="off"
              onChange={(event) => onChange('secret', event.target.value.replace(/\s/g, ''))}
            />
          </FormGroup>

          <TotpFields
            value={form.totp}
            onChange={(settings) =>
              setForm((current) => ({ ...current, totp: customTotp(settings).totp }))
            }
          />

          <Buttons>
            <Button
              type="submit"
              aria-label={t('create.add')}
              color="primary"
              variant="contained"
              size="medium"
              disabled={!isValid || !settingsValid || busy}
            >
              {t('create.add')}
            </Button>
          </Buttons>
        </form>
      </Box>

      <IconsModal
        open={openIconsModal}
        onIconClick={onIconClick}
        onClose={() => setOpenIconsModal(false)}
      />
    </>
  )
}

export default Create
